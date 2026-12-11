-- =====================================================================
-- security_setup.sql  -  RBAC, department-only access, data masking,
-- StudentID encryption and audit logging
-- University Library Analytics DW (MySQL / MariaDB - XAMPP)
--
-- Run as root AFTER scripts 01-05 and the first ETL load:
--   cd 07_Security_Documentation
--   mysql -u root -e "source security_setup.sql"
-- Safe to run again (IF NOT EXISTS / OR REPLACE everywhere).
-- Server-level settings (TLS and encryption at rest) are in Part B: security_server_setup.md
-- =====================================================================
--  Role             Who                    Access
--  role_admin       dw_admin               everything; may reveal a real StudentID (audited)
--  role_analyst     analyst_jane           read-only on the whole warehouse, StudentID masked
--  role_dept_head   head_cs ... head_sci   read-only, ONLY their own department (views)
--  role_etl         etl_service            loads data; cannot drop tables or grant rights
-- =====================================================================

-- ---------------------------------------------------------------- 0. Clean-up of risky defaults
-- An anonymous user (''@'localhost') would let anyone log in without a name and would
-- also "steal" logins of the named users below, so it is removed.
DROP USER IF EXISTS ''@'localhost';
DROP USER IF EXISTS ''@'127.0.0.1';

-- ---------------------------------------------------------------- 1. Roles and their rights
CREATE ROLE IF NOT EXISTS role_admin;
CREATE ROLE IF NOT EXISTS role_analyst;
CREATE ROLE IF NOT EXISTS role_dept_head;
CREATE ROLE IF NOT EXISTS role_etl;

-- Admin: full access to both databases
GRANT ALL PRIVILEGES ON library_dw.*      TO role_admin;
GRANT ALL PRIVILEGES ON library_staging.* TO role_admin;

-- ETL service: read and write data only (no DROP, no ALTER, no GRANT)
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE TEMPORARY TABLES ON library_staging.* TO role_etl;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE TEMPORARY TABLES ON library_dw.*      TO role_etl;

-- Analyst: read-only on every warehouse table and view, table by table.
-- dim_student is granted column by column, so the hash and the encrypted ID stay hidden.
GRANT SELECT ON library_dw.dim_date             TO role_analyst;
GRANT SELECT ON library_dw.dim_time_slot        TO role_analyst;
GRANT SELECT ON library_dw.dim_department       TO role_analyst;
GRANT SELECT ON library_dw.dim_user_type        TO role_analyst;
GRANT SELECT ON library_dw.dim_book             TO role_analyst;
GRANT SELECT ON library_dw.dim_digital_resource TO role_analyst;
GRANT SELECT ON library_dw.dim_room             TO role_analyst;
GRANT SELECT ON library_dw.dim_purpose          TO role_analyst;
GRANT SELECT ON library_dw.fact_book_loan       TO role_analyst;
GRANT SELECT ON library_dw.fact_digital_usage   TO role_analyst;
GRANT SELECT ON library_dw.fact_room_booking    TO role_analyst;
GRANT SELECT ON library_dw.library_usage_fact   TO role_analyst;
GRANT SELECT ON library_dw.v_usage              TO role_analyst;
GRANT SELECT ON library_dw.v_book_loans         TO role_analyst;
GRANT SELECT ON library_dw.v_digital_usage      TO role_analyst;
GRANT SELECT ON library_dw.v_room_bookings      TO role_analyst;
GRANT SELECT ON library_dw.v_pivot_resource_by_department TO role_analyst;
GRANT SELECT (student_key, student_id_masked, student_level, intake_year, department_key)
      ON library_dw.dim_student TO role_analyst;

-- ---------------------------------------------------------------- 2. Department-only access (row-level security)
-- Which department each department head may see
CREATE TABLE IF NOT EXISTS library_dw.sec_user_department (
    username        VARCHAR(32) PRIMARY KEY,
    department_key  SMALLINT NOT NULL,
    granted_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (department_key) REFERENCES library_dw.dim_department(department_key)
);
INSERT INTO library_dw.sec_user_department (username, department_key) VALUES
 ('head_cs',1),('head_eng',2),('head_bus',3),('head_med',4),('head_law',5),('head_edu',6),('head_art',7),('head_sci',8)
ON DUPLICATE KEY UPDATE department_key = VALUES(department_key);

-- MariaDB / MySQL have no built-in row-level security, so heads read these views instead of tables.
-- USER() = the person who logged in (e.g. head_cs@localhost); the view keeps only rows of
-- that person's department. SQL SECURITY DEFINER: the view runs with the creator's rights,
-- so heads need no access to the tables underneath.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW library_dw.v_dept_usage AS
SELECT * FROM library_dw.v_usage
WHERE department_key IN (SELECT department_key FROM library_dw.sec_user_department
                         WHERE username = SUBSTRING_INDEX(USER(), '@', 1));

CREATE OR REPLACE SQL SECURITY DEFINER VIEW library_dw.v_dept_book_loans AS
SELECT * FROM library_dw.v_book_loans
WHERE department_key IN (SELECT department_key FROM library_dw.sec_user_department
                         WHERE username = SUBSTRING_INDEX(USER(), '@', 1));

CREATE OR REPLACE SQL SECURITY DEFINER VIEW library_dw.v_dept_digital_usage AS
SELECT * FROM library_dw.v_digital_usage
WHERE department_key IN (SELECT department_key FROM library_dw.sec_user_department
                         WHERE username = SUBSTRING_INDEX(USER(), '@', 1));

CREATE OR REPLACE SQL SECURITY DEFINER VIEW library_dw.v_dept_room_bookings AS
SELECT * FROM library_dw.v_room_bookings
WHERE department_key IN (SELECT department_key FROM library_dw.sec_user_department
                         WHERE username = SUBSTRING_INDEX(USER(), '@', 1));

GRANT SELECT ON library_dw.v_dept_usage         TO role_dept_head;
GRANT SELECT ON library_dw.v_dept_book_loans    TO role_dept_head;
GRANT SELECT ON library_dw.v_dept_digital_usage TO role_dept_head;
GRANT SELECT ON library_dw.v_dept_room_bookings TO role_dept_head;
GRANT SELECT ON library_dw.dim_date             TO role_dept_head;
GRANT SELECT ON library_dw.dim_department       TO role_dept_head;

-- ---------------------------------------------------------------- 3. StudentID encryption
-- The key lives in its own database that only root can read. It is generated randomly
-- here, so it never appears in any script, query text or log.
-- (MariaDB 10.4 has no keyring functions; MySQL 8 would use keyring_udf instead.)
CREATE DATABASE IF NOT EXISTS library_secure CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS library_secure.sec_key (
    key_name    VARCHAR(40) PRIMARY KEY,
    key_value   VARBINARY(32) NOT NULL,
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
);
-- 32 random bytes (256 bits); INSERT IGNORE = keep the existing key if it is already there
INSERT IGNORE INTO library_secure.sec_key (key_name, key_value)
VALUES ('dw_student_key', UNHEX(SHA2(CONCAT(UUID(), RAND(), NOW(6), CONNECTION_ID()), 256)));

DELIMITER //
-- Used by the ETL. A random 8-character salt is added in front of the ID before encryption,
-- so the same StudentID never gives the same encrypted value twice.
CREATE OR REPLACE FUNCTION library_dw.fn_encrypt_student_id(p_id VARCHAR(20)) RETURNS VARBINARY(64)
NOT DETERMINISTIC READS SQL DATA SQL SECURITY DEFINER
BEGIN
  RETURN AES_ENCRYPT(CONCAT(LEFT(MD5(RAND()), 8), '|', p_id),
                     (SELECT key_value FROM library_secure.sec_key WHERE key_name = 'dw_student_key'));
END//
DELIMITER ;
GRANT EXECUTE ON FUNCTION library_dw.fn_encrypt_student_id TO role_etl;

-- ---------------------------------------------------------------- 4. Audit log
CREATE TABLE IF NOT EXISTS library_dw.audit_log (
    audit_id     BIGINT AUTO_INCREMENT PRIMARY KEY,
    event_time   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    db_user      VARCHAR(100) NOT NULL,
    action       VARCHAR(30)  NOT NULL,      -- LOGIN, INSERT, UPDATE, DELETE, REVEAL_ID, ETL_LOAD
    object_name  VARCHAR(100) NOT NULL,
    detail       VARCHAR(500)
);

-- 4a. every login is recorded: init_connect runs a statement at the start of each session
--     (not for root). Add the same line to my.ini so it survives a restart (see Part B).
SET GLOBAL init_connect = "INSERT INTO library_dw.audit_log (db_user, action, object_name) VALUES (USER(), 'LOGIN', 'library_dw')";

-- 4b. changes to access rights and to student data
--     (skipped while backup_restore.py replays a backup: it sets @dw_restore and logs one RESTORE event instead)
DELIMITER //
CREATE OR REPLACE TRIGGER library_dw.trg_audit_access_ins AFTER INSERT ON library_dw.sec_user_department FOR EACH ROW
  IF @dw_restore IS NULL THEN
    INSERT INTO library_dw.audit_log (db_user, action, object_name, detail)
    VALUES (USER(), 'INSERT', 'sec_user_department', CONCAT(NEW.username, ' -> department ', NEW.department_key));
  END IF//
CREATE OR REPLACE TRIGGER library_dw.trg_audit_access_upd AFTER UPDATE ON library_dw.sec_user_department FOR EACH ROW
  IF @dw_restore IS NULL THEN
    INSERT INTO library_dw.audit_log (db_user, action, object_name, detail)
    VALUES (USER(), 'UPDATE', 'sec_user_department', CONCAT(NEW.username, ': ', OLD.department_key, ' -> ', NEW.department_key));
  END IF//
CREATE OR REPLACE TRIGGER library_dw.trg_audit_access_del AFTER DELETE ON library_dw.sec_user_department FOR EACH ROW
  IF @dw_restore IS NULL THEN
    INSERT INTO library_dw.audit_log (db_user, action, object_name, detail)
    VALUES (USER(), 'DELETE', 'sec_user_department', OLD.username);
  END IF//
CREATE OR REPLACE TRIGGER library_dw.trg_audit_student_del AFTER DELETE ON library_dw.dim_student FOR EACH ROW
  IF @dw_restore IS NULL THEN
    INSERT INTO library_dw.audit_log (db_user, action, object_name, detail)
    VALUES (USER(), 'DELETE', 'dim_student', CONCAT('student_key ', OLD.student_key));
  END IF//

-- 4c. Admin only: reveal a real StudentID (e.g. to contact a student about an overdue book).
--     A reason is required and every reveal is written to the audit log.
CREATE OR REPLACE PROCEDURE library_dw.sp_reveal_student_id(IN p_student_key INT, IN p_reason VARCHAR(200))
SQL SECURITY DEFINER
BEGIN
  IF p_reason IS NULL OR CHAR_LENGTH(p_reason) < 10 THEN
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A business reason (10+ characters) is required';
  END IF;
  INSERT INTO library_dw.audit_log (db_user, action, object_name, detail)
  VALUES (USER(), 'REVEAL_ID', 'dim_student', CONCAT('student_key ', p_student_key, ' - ', p_reason));
  SELECT s.student_key, s.student_id_masked,
         SUBSTRING_INDEX(CAST(AES_DECRYPT(s.student_id_enc, k.key_value) AS CHAR), '|', -1) AS student_id
  FROM library_dw.dim_student s
  CROSS JOIN library_secure.sec_key k
  WHERE s.student_key = p_student_key AND k.key_name = 'dw_student_key';
END//
DELIMITER ;
GRANT EXECUTE ON PROCEDURE library_dw.sp_reveal_student_id TO role_admin;

-- 4d. every SQL statement is written to mysql.general_log (who ran what, when)
SET GLOBAL log_output  = 'TABLE';
SET GLOBAL general_log = ON;
CREATE OR REPLACE VIEW library_dw.v_audit_data_access AS
SELECT event_time, SUBSTRING_INDEX(user_host, '[', 1) AS db_user, LEFT(CAST(argument AS CHAR), 300) AS statement
FROM mysql.general_log
WHERE command_type = 'Query'
  AND (user_host LIKE 'analyst%' OR user_host LIKE 'head\_%' OR user_host LIKE 'dw_admin%');

-- 4e. data-changing statements against the warehouse, from ANY account (root included).
--     Used by the admin "Audit & health" page to spot deletions that did not come from the ETL.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW library_dw.v_audit_changes AS
SELECT event_time, SUBSTRING_INDEX(user_host, '[', 1) AS db_user, LEFT(CAST(argument AS CHAR), 300) AS statement
FROM mysql.general_log
WHERE command_type = 'Query'
  AND CAST(argument AS CHAR) REGEXP '^[[:space:]]*(DELETE|UPDATE|DROP|TRUNCATE|ALTER|GRANT|REVOKE)'
  AND CAST(argument AS CHAR) REGEXP 'fact_|dim_|library_usage_fact|sec_user_department|audit_log';
GRANT SELECT ON library_dw.v_audit_changes TO role_admin;

-- ---------------------------------------------------------------- 5. Users (demo passwords - change them!)
-- Password expiry: 365 days. Locking after 5 wrong passwords is set server-wide
-- (max_password_errors, see Part B). REQUIRE SSL is added in Part B once TLS is on.
CREATE USER IF NOT EXISTS 'dw_admin'@'%'     IDENTIFIED BY 'Admin#2026!'   PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'analyst_jane'@'%' IDENTIFIED BY 'Analyst#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'etl_service'@'%'  IDENTIFIED BY 'Etl#2026!';
CREATE USER IF NOT EXISTS 'head_cs'@'%'  IDENTIFIED BY 'HeadCS#2026!'  PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_eng'@'%' IDENTIFIED BY 'HeadENG#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_bus'@'%' IDENTIFIED BY 'HeadBUS#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_med'@'%' IDENTIFIED BY 'HeadMED#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_law'@'%' IDENTIFIED BY 'HeadLAW#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_edu'@'%' IDENTIFIED BY 'HeadEDU#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_art'@'%' IDENTIFIED BY 'HeadART#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;
CREATE USER IF NOT EXISTS 'head_sci'@'%' IDENTIFIED BY 'HeadSCI#2026!' PASSWORD EXPIRE INTERVAL 365 DAY;

-- one role per user, switched on automatically at login (DEFAULT ROLE)
GRANT role_admin     TO 'dw_admin'@'%';      SET DEFAULT ROLE role_admin     FOR 'dw_admin'@'%';
GRANT role_analyst   TO 'analyst_jane'@'%';  SET DEFAULT ROLE role_analyst   FOR 'analyst_jane'@'%';
GRANT role_etl       TO 'etl_service'@'%';   SET DEFAULT ROLE role_etl       FOR 'etl_service'@'%';
GRANT role_dept_head TO 'head_cs'@'%';       SET DEFAULT ROLE role_dept_head FOR 'head_cs'@'%';
GRANT role_dept_head TO 'head_eng'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_eng'@'%';
GRANT role_dept_head TO 'head_bus'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_bus'@'%';
GRANT role_dept_head TO 'head_med'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_med'@'%';
GRANT role_dept_head TO 'head_law'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_law'@'%';
GRANT role_dept_head TO 'head_edu'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_edu'@'%';
GRANT role_dept_head TO 'head_art'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_art'@'%';
GRANT role_dept_head TO 'head_sci'@'%';      SET DEFAULT ROLE role_dept_head FOR 'head_sci'@'%';

-- the login audit (4a) runs before the role is active, so this one right is given to each user directly
GRANT INSERT ON library_dw.audit_log TO 'dw_admin'@'%', 'analyst_jane'@'%', 'etl_service'@'%',
      'head_cs'@'%', 'head_eng'@'%', 'head_bus'@'%', 'head_med'@'%', 'head_law'@'%', 'head_edu'@'%', 'head_art'@'%', 'head_sci'@'%';

FLUSH PRIVILEGES;

-- ---------------------------------------------------------------- check
SELECT user AS account, default_role FROM mysql.user
WHERE user IN ('dw_admin','analyst_jane','etl_service') OR user LIKE 'head\_%' ORDER BY default_role, user;
