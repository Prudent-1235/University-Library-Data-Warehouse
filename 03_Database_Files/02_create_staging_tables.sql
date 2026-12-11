-- =====================================================================
-- 02_create_staging_tables.sql
-- Staging area. Raw tables keep every column as TEXT exactly as it
-- arrived, so a bad value never stops the load - it is caught and
-- logged by the ETL validation rules instead.
-- =====================================================================
USE library_staging;

-- ---------------------------------------------------------------- raw landing tables
CREATE TABLE stg_book_transactions_raw (
    batch_id       INT,
    src_row        INT,
    TransactionID  VARCHAR(50),
    StudentID      VARCHAR(50),
    BookISBN       VARCHAR(50),
    CheckoutDate   VARCHAR(50),
    ReturnDate     VARCHAR(50),
    Department     VARCHAR(100),
    BookCategory   VARCHAR(100),
    loaded_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE stg_digital_usage_raw (
    batch_id         INT,
    sheet_name       VARCHAR(50),
    src_row          INT,
    `Date`           VARCHAR(50),
    UserID           VARCHAR(50),
    UserType         VARCHAR(50),
    ResourceType     VARCHAR(50),
    ResourceTitle    VARCHAR(255),
    Faculty          VARCHAR(100),
    DownloadCount    VARCHAR(50),
    Duration_Minutes VARCHAR(50),
    loaded_at        DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE stg_room_bookings_raw (
    batch_id       INT,
    src_row        INT,
    BookingID      VARCHAR(50),
    RoomNumber     VARCHAR(50),
    BookingDate    VARCHAR(50),
    TimeSlot       VARCHAR(50),
    StudentID      VARCHAR(50),
    DurationHours  VARCHAR(50),
    Purpose        VARCHAR(100),
    loaded_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- student master data (used to fill missing departments)
CREATE TABLE stg_student_master (
    StudentID   VARCHAR(20) PRIMARY KEY,
    Department  VARCHAR(100),
    Level       VARCHAR(30),
    IntakeYear  INT
);

-- ---------------------------------------------------------------- cleaned (typed) tables
CREATE TABLE stg_book_loans_clean (
    transaction_id  INT PRIMARY KEY,
    student_id      VARCHAR(20) NOT NULL,
    isbn            CHAR(13)    NOT NULL,
    checkout_date   DATE        NOT NULL,
    return_date     DATE        NULL,
    dept_code       VARCHAR(5)  NOT NULL,
    book_category   VARCHAR(30) NOT NULL,
    dept_imputed    TINYINT(1)  NOT NULL DEFAULT 0
);

CREATE TABLE stg_digital_usage_clean (
    row_id            INT AUTO_INCREMENT PRIMARY KEY,
    usage_date        DATE         NOT NULL,
    user_id           VARCHAR(20)  NOT NULL,
    user_type         VARCHAR(20)  NOT NULL,
    resource_type     VARCHAR(20)  NOT NULL,
    resource_title    VARCHAR(255) NOT NULL,
    dept_code         VARCHAR(5)   NOT NULL,
    download_count    INT          NOT NULL,
    duration_minutes  INT          NULL,
    duration_estimate INT          NULL,
    duration_imputed  TINYINT(1)   NOT NULL DEFAULT 0,
    is_outlier        TINYINT(1)   NOT NULL DEFAULT 0
);

CREATE TABLE stg_room_bookings_clean (
    booking_id      INT PRIMARY KEY,
    room_code       VARCHAR(10)  NOT NULL,
    booking_date    DATE         NOT NULL,
    slot_code       VARCHAR(20)  NOT NULL,
    student_id      VARCHAR(20)  NULL,          -- NULL = walk-in
    duration_hours  DECIMAL(4,2) NOT NULL,
    purpose         VARCHAR(40)  NOT NULL
);

-- ---------------------------------------------------------------- ETL control and logging
CREATE TABLE etl_batch (
    batch_id        INT AUTO_INCREMENT PRIMARY KEY,
    load_type       ENUM('FULL','INCREMENTAL') NOT NULL,
    started_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at     DATETIME NULL,
    status          ENUM('RUNNING','SUCCESS','FAILED') NOT NULL DEFAULT 'RUNNING',
    rows_extracted  INT DEFAULT 0,
    rows_loaded     INT DEFAULT 0,
    rows_rejected   INT DEFAULT 0,
    message         TEXT
);

CREATE TABLE etl_error_log (
    error_id       BIGINT AUTO_INCREMENT PRIMARY KEY,
    batch_id       INT,
    logged_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    source_system  VARCHAR(20) NOT NULL,      -- BOOKS / DIGITAL / ROOMS
    source_key     VARCHAR(60),               -- e.g. TransactionID or sheet:row
    rule_code      VARCHAR(20) NOT NULL,      -- e.g. DQ-DATE-01
    severity       ENUM('INFO','WARN','REJECT') NOT NULL,
    column_name    VARCHAR(60),
    bad_value      VARCHAR(255),
    action_taken   VARCHAR(255),
    INDEX ix_err_batch (batch_id, source_system, rule_code)
);

CREATE TABLE etl_dq_metrics (
    batch_id       INT,
    source_system  VARCHAR(20),
    metric         VARCHAR(60),
    before_value   INT,
    after_value    INT,
    PRIMARY KEY (batch_id, source_system, metric)
);

-- high-water marks for incremental loads
CREATE TABLE etl_watermark (
    source_system  VARCHAR(20) PRIMARY KEY,
    last_key       BIGINT,
    last_date      DATE,
    updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
