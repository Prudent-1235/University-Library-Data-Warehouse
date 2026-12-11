-- =====================================================================
-- 03_create_dimension_tables.sql
-- Conformed dimensions shared by all fact tables.
-- Every dimension uses an integer surrogate key.
-- Special rows:  -1 = Unknown / Walk-in,  -2 = Not applicable
-- Safe to run again: it drops and recreates every dimension.
-- =====================================================================
USE library_dw;

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS dim_date, dim_time_slot, dim_department, dim_user_type, dim_purpose,
                     dim_student, dim_book, dim_digital_resource, dim_room;
SET FOREIGN_KEY_CHECKS = 1;

-- ---------------------------------------------------------------- DATE (Time dimension)
CREATE TABLE dim_date (
    date_key         INT PRIMARY KEY,            -- YYYYMMDD, 99991231 = "Not returned"
    full_date        DATE NOT NULL UNIQUE,
    day_of_month     TINYINT NOT NULL,
    day_name         VARCHAR(9) NOT NULL,
    day_of_week      TINYINT NOT NULL,           -- 1 = Monday ... 7 = Sunday
    is_weekend       TINYINT(1) NOT NULL,
    week_of_year     TINYINT NOT NULL,
    week_start_date  DATE NOT NULL,              -- Monday of the week (roll-up Day -> Week)
    month_num        TINYINT NOT NULL,
    month_name       VARCHAR(9) NOT NULL,
    month_label      CHAR(7) NOT NULL,           -- 2024-03
    quarter_num      TINYINT NOT NULL,
    quarter_label    CHAR(7) NOT NULL,           -- 2024-Q1
    year_num         SMALLINT NOT NULL,
    academic_year    CHAR(9) NOT NULL,           -- 2024/2025 (September - August)
    semester         VARCHAR(12) NOT NULL,
    is_exam_period   TINYINT(1) NOT NULL
);

-- one row per day from 2023-01-01 to 2027-12-31.
-- The day numbers 0..9999 come from four small digit lists multiplied together
-- (works on every MySQL / MariaDB version).
INSERT INTO dim_date
SELECT CAST(DATE_FORMAT(dt,'%Y%m%d') AS UNSIGNED), dt, DAY(dt), DAYNAME(dt), WEEKDAY(dt)+1,
       WEEKDAY(dt) >= 5, WEEK(dt,3), dt - INTERVAL WEEKDAY(dt) DAY,
       MONTH(dt), MONTHNAME(dt), DATE_FORMAT(dt,'%Y-%m'), QUARTER(dt),
       CONCAT(YEAR(dt),'-Q',QUARTER(dt)), YEAR(dt),
       IF(MONTH(dt) >= 9, CONCAT(YEAR(dt),'/',YEAR(dt)+1), CONCAT(YEAR(dt)-1,'/',YEAR(dt))),
       CASE WHEN MONTH(dt) BETWEEN 9 AND 12 THEN 'Semester 1'
            WHEN MONTH(dt) BETWEEN 1 AND 5  THEN 'Semester 2' ELSE 'Summer' END,
       DATE_FORMAT(dt,'%m%d') BETWEEN '0415' AND '0531' OR DATE_FORMAT(dt,'%m%d') BETWEEN '1115' AND '1215'
FROM (
    SELECT DATE('2023-01-01') + INTERVAL (a.n + 10*b.n + 100*c.n + 1000*d.n) DAY AS dt
    FROM       (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
                UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) a
    CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
                UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) b
    CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
                UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) c
    CROSS JOIN (SELECT 0 n UNION ALL SELECT 1) d
) days
WHERE dt <= '2027-12-31';

-- special row: a book that has not come back yet points here
INSERT INTO dim_date VALUES
 (99991231,'9999-12-31',31,'N/A',0,0,0,'9999-12-31',12,'N/A','N/A',0,'N/A',9999,'N/A','N/A',0);

-- ---------------------------------------------------------------- TIME SLOT (standard time blocks)
CREATE TABLE dim_time_slot (
    slot_key     TINYINT PRIMARY KEY,
    slot_code    VARCHAR(20) NOT NULL UNIQUE,
    slot_label   VARCHAR(40) NOT NULL,
    start_hour   TINYINT NULL,                   -- NULL when the source only said "Morning"/"AM"
    day_part     VARCHAR(10) NOT NULL            -- Morning / Afternoon / Evening
);
INSERT INTO dim_time_slot VALUES
 (1,'08-10','08:00-10:00',8,'Morning'),   (2,'10-12','10:00-12:00',10,'Morning'),
 (3,'12-14','12:00-14:00',12,'Afternoon'),(4,'14-16','14:00-16:00',14,'Afternoon'),
 (5,'16-18','16:00-18:00',16,'Afternoon'),(6,'18-20','18:00-20:00',18,'Evening'),
 (7,'20-22','20:00-22:00',20,'Evening'),
 (8,'MORNING','Morning (exact time unknown)',NULL,'Morning'),
 (9,'AFTERNOON','Afternoon (exact time unknown)',NULL,'Afternoon'),
 (10,'EVENING','Evening (exact time unknown)',NULL,'Evening');

-- ---------------------------------------------------------------- DEPARTMENT
CREATE TABLE dim_department (
    department_key  SMALLINT PRIMARY KEY,
    dept_code       VARCHAR(5)  NOT NULL UNIQUE,
    dept_name       VARCHAR(60) NOT NULL,
    faculty_group   VARCHAR(30) NOT NULL
);
INSERT INTO dim_department VALUES
 (-1,'UNK','Unknown / Walk-in','Unknown'),
 (1,'CS','Computer Science','STEM'),   (2,'ENG','Engineering','STEM'),
 (3,'BUS','Business','Social Sciences'),(4,'MED','Medicine & Health Sciences','Health'),
 (5,'LAW','Law','Social Sciences'),     (6,'EDU','Education','Social Sciences'),
 (7,'ART','Arts & Humanities','Humanities'),(8,'SCI','Natural Sciences','STEM');

-- ---------------------------------------------------------------- USER TYPE
CREATE TABLE dim_user_type (
    user_type_key  TINYINT PRIMARY KEY,
    user_type      VARCHAR(20) NOT NULL UNIQUE    -- Undergraduate, Graduate, Faculty, Staff, Walk-in
);
INSERT INTO dim_user_type VALUES (-1,'Walk-in / Unknown'),(1,'Undergraduate'),(2,'Graduate'),(3,'Faculty'),(4,'Staff');

-- ---------------------------------------------------------------- STUDENT (privacy-protected)
CREATE TABLE dim_student (
    student_key       INT PRIMARY KEY,
    student_id_hash   CHAR(64)     NOT NULL UNIQUE,   -- SHA-256 of StudentID (lookup key)
    student_id_masked VARCHAR(20)  NOT NULL,          -- STU-2024-*** (what users see)
    student_id_enc    VARBINARY(64) NULL,             -- AES_ENCRYPT(StudentID) - admin only
    student_level     VARCHAR(15)  NOT NULL,          -- Undergraduate / Graduate
    intake_year       SMALLINT     NULL,
    department_key    SMALLINT     NOT NULL,
    CONSTRAINT fk_student_dept FOREIGN KEY (department_key) REFERENCES dim_department(department_key)
);
INSERT INTO dim_student VALUES
 (-1, REPEAT('0',64), 'WALK-IN', NULL, 'Unknown', NULL, -1),
 (-2, REPEAT('F',64), 'NON-STUDENT', NULL, 'N/A', NULL, -1);

-- ---------------------------------------------------------------- BOOK (physical resource)
CREATE TABLE dim_book (
    book_key       INT AUTO_INCREMENT PRIMARY KEY,
    isbn           CHAR(13)    NOT NULL UNIQUE,      -- 13 digits, no hyphens
    book_category  VARCHAR(30) NOT NULL              -- Textbook, Reference, Fiction, ...
);
INSERT INTO dim_book (book_key, isbn, book_category) VALUES (-1,'0000000000000','Unknown');

-- ---------------------------------------------------------------- DIGITAL RESOURCE
CREATE TABLE dim_digital_resource (
    resource_key    INT AUTO_INCREMENT PRIMARY KEY,
    resource_title  VARCHAR(255) NOT NULL,
    resource_type   VARCHAR(20)  NOT NULL,           -- E-book, Journal, Article, Database
    UNIQUE KEY uq_resource (resource_title(200), resource_type)
);

-- ---------------------------------------------------------------- ROOM (Location dimension)
CREATE TABLE dim_room (
    room_key     SMALLINT AUTO_INCREMENT PRIMARY KEY,
    room_code    VARCHAR(10) NOT NULL UNIQUE,        -- standard format R101
    floor_num    TINYINT     NOT NULL,
    branch_name  VARCHAR(60) NOT NULL DEFAULT 'Main Library'   -- ready for a new branch
);

-- ---------------------------------------------------------------- PURPOSE
CREATE TABLE dim_purpose (
    purpose_key  TINYINT PRIMARY KEY,
    purpose      VARCHAR(40) NOT NULL UNIQUE
);
INSERT INTO dim_purpose VALUES (-1,'Unknown'),(1,'Study'),(2,'Group Project'),(3,'Meeting'),
 (4,'Exam Preparation'),(5,'Presentation Practice'),(6,'Tutoring');

-- ---------------------------------------------------------------- check
SELECT 'dim_date' AS dimension, COUNT(*) AS row_count FROM dim_date
UNION ALL SELECT 'dim_time_slot', COUNT(*) FROM dim_time_slot
UNION ALL SELECT 'dim_department', COUNT(*) FROM dim_department
UNION ALL SELECT 'dim_user_type', COUNT(*) FROM dim_user_type
UNION ALL SELECT 'dim_student', COUNT(*) FROM dim_student
UNION ALL SELECT 'dim_book', COUNT(*) FROM dim_book
UNION ALL SELECT 'dim_digital_resource', COUNT(*) FROM dim_digital_resource
UNION ALL SELECT 'dim_room', COUNT(*) FROM dim_room
UNION ALL SELECT 'dim_purpose', COUNT(*) FROM dim_purpose;
