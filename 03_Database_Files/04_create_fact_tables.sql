-- =====================================================================
-- 04_create_fact_tables.sql
-- Galaxy schema (fact constellation): one fact table per business
-- process, all sharing the same dimensions, plus library_usage_fact
-- which combines the three services for cross-service questions.
-- Safe to run again: it drops and recreates the four fact tables.
-- Run AFTER 03_create_dimension_tables.sql (facts point to dimensions).
-- =====================================================================
USE library_dw;

DROP TABLE IF EXISTS library_usage_fact, fact_room_booking, fact_digital_usage, fact_book_loan;

-- ---------------------------------------------------------------- Book loans
-- Grain: one row per book checkout. Updated when the book is returned.
CREATE TABLE fact_book_loan (
    loan_key            BIGINT AUTO_INCREMENT PRIMARY KEY,
    transaction_id      INT NOT NULL UNIQUE,              -- source TransactionID
    checkout_date_key   INT NOT NULL,
    return_date_key     INT NOT NULL,                     -- 99991231 = not returned
    student_key         INT NOT NULL,
    department_key      SMALLINT NOT NULL,
    book_key            INT NOT NULL,
    user_type_key       TINYINT NOT NULL,
    loan_count          TINYINT NOT NULL DEFAULT 1,
    loan_duration_days  SMALLINT NULL,                    -- NULL while not returned
    is_returned         TINYINT(1) NOT NULL,
    is_overdue          TINYINT(1) NOT NULL,              -- kept more than 21 days
    batch_id            INT,
    CONSTRAINT fk_loan_checkout FOREIGN KEY (checkout_date_key) REFERENCES dim_date(date_key),
    CONSTRAINT fk_loan_return   FOREIGN KEY (return_date_key)   REFERENCES dim_date(date_key),
    CONSTRAINT fk_loan_student  FOREIGN KEY (student_key)       REFERENCES dim_student(student_key),
    CONSTRAINT fk_loan_dept     FOREIGN KEY (department_key)    REFERENCES dim_department(department_key),
    CONSTRAINT fk_loan_book     FOREIGN KEY (book_key)          REFERENCES dim_book(book_key),
    CONSTRAINT fk_loan_usertype FOREIGN KEY (user_type_key)     REFERENCES dim_user_type(user_type_key),
    CONSTRAINT ck_loan_duration CHECK (loan_duration_days IS NULL OR loan_duration_days >= 0)
);

-- ---------------------------------------------------------------- Digital downloads
-- Grain: one row per user, resource and day from the export.
CREATE TABLE fact_digital_usage (
    usage_key            BIGINT AUTO_INCREMENT PRIMARY KEY,
    date_key             INT NOT NULL,
    student_key          INT NOT NULL,                    -- -2 for staff / faculty
    department_key       SMALLINT NOT NULL,
    resource_key         INT NOT NULL,
    user_type_key        TINYINT NOT NULL,
    download_count       INT NOT NULL,
    duration_minutes     INT NULL,                        -- as recorded (NULL for old records)
    duration_estimate    INT NULL,                        -- recorded value, or average if missing
    duration_imputed     TINYINT(1) NOT NULL DEFAULT 0,   -- 1 = estimate was used
    is_outlier           TINYINT(1) NOT NULL DEFAULT 0,   -- bulk download, excluded from totals
    batch_id             INT,
    CONSTRAINT fk_dig_date     FOREIGN KEY (date_key)       REFERENCES dim_date(date_key),
    CONSTRAINT fk_dig_student  FOREIGN KEY (student_key)    REFERENCES dim_student(student_key),
    CONSTRAINT fk_dig_dept     FOREIGN KEY (department_key) REFERENCES dim_department(department_key),
    CONSTRAINT fk_dig_resource FOREIGN KEY (resource_key)   REFERENCES dim_digital_resource(resource_key),
    CONSTRAINT fk_dig_usertype FOREIGN KEY (user_type_key)  REFERENCES dim_user_type(user_type_key),
    CONSTRAINT ck_dig_count    CHECK (download_count > 0)
);

-- ---------------------------------------------------------------- Room bookings
-- Grain: one row per booking (after removing duplicates).
CREATE TABLE fact_room_booking (
    booking_key      BIGINT AUTO_INCREMENT PRIMARY KEY,
    booking_id       INT NOT NULL UNIQUE,                 -- source BookingID
    date_key         INT NOT NULL,
    slot_key         TINYINT NOT NULL,
    room_key         SMALLINT NOT NULL,
    student_key      INT NOT NULL,                        -- -1 = walk-in
    department_key   SMALLINT NOT NULL,
    purpose_key      TINYINT NOT NULL,
    user_type_key    TINYINT NOT NULL,
    booking_count    TINYINT NOT NULL DEFAULT 1,
    duration_hours   DECIMAL(4,2) NOT NULL,
    is_walk_in       TINYINT(1) NOT NULL,
    batch_id         INT,
    CONSTRAINT fk_room_date     FOREIGN KEY (date_key)       REFERENCES dim_date(date_key),
    CONSTRAINT fk_room_slot     FOREIGN KEY (slot_key)       REFERENCES dim_time_slot(slot_key),
    CONSTRAINT fk_room_room     FOREIGN KEY (room_key)       REFERENCES dim_room(room_key),
    CONSTRAINT fk_room_student  FOREIGN KEY (student_key)    REFERENCES dim_student(student_key),
    CONSTRAINT fk_room_dept     FOREIGN KEY (department_key) REFERENCES dim_department(department_key),
    CONSTRAINT fk_room_purpose  FOREIGN KEY (purpose_key)    REFERENCES dim_purpose(purpose_key),
    CONSTRAINT fk_room_usertype FOREIGN KEY (user_type_key)  REFERENCES dim_user_type(user_type_key),
    CONSTRAINT ck_room_hours    CHECK (duration_hours > 0 AND duration_hours <= 12)
);

-- ---------------------------------------------------------------- library_usage_fact (combined)
-- Grain: date x department x user type x service. Rebuilt by the ETL.
CREATE TABLE library_usage_fact (
    date_key        INT NOT NULL,
    department_key  SMALLINT NOT NULL,
    user_type_key   TINYINT NOT NULL,
    service_type    ENUM('Physical','Digital','Room') NOT NULL,
    usage_count     INT NOT NULL,          -- loans, downloads or bookings
    active_users    INT NOT NULL,          -- distinct students that day
    PRIMARY KEY (date_key, department_key, user_type_key, service_type),
    CONSTRAINT fk_use_date     FOREIGN KEY (date_key)       REFERENCES dim_date(date_key),
    CONSTRAINT fk_use_dept     FOREIGN KEY (department_key) REFERENCES dim_department(department_key),
    CONSTRAINT fk_use_usertype FOREIGN KEY (user_type_key)  REFERENCES dim_user_type(user_type_key)
);

-- ---------------------------------------------------------------- check
SELECT TABLE_NAME AS fact_table, COUNT(*) AS foreign_keys
FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = 'library_dw' AND TABLE_NAME LIKE '%fact%'
GROUP BY TABLE_NAME ORDER BY TABLE_NAME;
