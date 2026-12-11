-- =====================================================================
-- 05_create_indexes.sql
-- Index strategy:
--  * every foreign key in a fact table is indexed (fast star joins);
--    MariaDB/MySQL create these automatically for FOREIGN KEY constraints,
--    the composite indexes below match the most common filters
--  * department + date: department dashboard and department-head views
--  * date + slot: peak-time heat map
--  * open loans: overdue list
-- Then the OLAP views used by reports and dashboards.
-- Safe to run again (IF NOT EXISTS / CREATE OR REPLACE).
-- =====================================================================
USE library_dw;

CREATE INDEX IF NOT EXISTS ix_loan_dept_date     ON fact_book_loan (department_key, checkout_date_key);
CREATE INDEX IF NOT EXISTS ix_loan_open          ON fact_book_loan (is_returned, checkout_date_key);
CREATE INDEX IF NOT EXISTS ix_loan_book          ON fact_book_loan (book_key, checkout_date_key);

CREATE INDEX IF NOT EXISTS ix_dig_dept_date      ON fact_digital_usage (department_key, date_key);
CREATE INDEX IF NOT EXISTS ix_dig_resource       ON fact_digital_usage (resource_key, date_key);
CREATE INDEX IF NOT EXISTS ix_dig_student        ON fact_digital_usage (student_key);

CREATE INDEX IF NOT EXISTS ix_room_date_slot     ON fact_room_booking (date_key, slot_key);
CREATE INDEX IF NOT EXISTS ix_room_dept_date     ON fact_room_booking (department_key, date_key);
CREATE INDEX IF NOT EXISTS ix_room_room          ON fact_room_booking (room_key, date_key);

CREATE INDEX IF NOT EXISTS ix_usage_dept_service ON library_usage_fact (department_key, service_type, date_key);

CREATE INDEX IF NOT EXISTS ix_date_hierarchy     ON dim_date (year_num, quarter_num, month_num);   -- drill-down
CREATE INDEX IF NOT EXISTS ix_date_week          ON dim_date (week_start_date);                    -- roll-up to week

-- =====================================================================
-- OLAP views (the "cube" used by queries and dashboards)
-- =====================================================================

-- Combined usage with all date levels: Year > Quarter > Month > Week > Day
CREATE OR REPLACE VIEW v_usage AS
SELECT d.full_date, d.year_num, d.quarter_label, d.month_label, d.month_name, d.week_start_date,
       d.day_name, d.day_of_week, dp.dept_code, dp.dept_name, ut.user_type,
       u.service_type, u.usage_count, u.active_users, u.department_key
FROM library_usage_fact u
JOIN dim_date d        ON d.date_key = u.date_key
JOIN dim_department dp ON dp.department_key = u.department_key
JOIN dim_user_type ut  ON ut.user_type_key = u.user_type_key;

-- Book loans with masked student ID
CREATE OR REPLACE VIEW v_book_loans AS
SELECT f.transaction_id, cd.full_date AS checkout_date, cd.year_num, cd.quarter_label, cd.month_label,
       IF(f.is_returned = 1, rd.full_date, NULL) AS return_date,
       dp.dept_code, dp.dept_name, s.student_id_masked, s.student_level, ut.user_type,
       b.isbn, b.book_category, f.loan_duration_days, f.is_returned, f.is_overdue, f.department_key
FROM fact_book_loan f
JOIN dim_date cd       ON cd.date_key = f.checkout_date_key
JOIN dim_date rd       ON rd.date_key = f.return_date_key
JOIN dim_department dp ON dp.department_key = f.department_key
JOIN dim_student s     ON s.student_key = f.student_key
JOIN dim_user_type ut  ON ut.user_type_key = f.user_type_key
JOIN dim_book b        ON b.book_key = f.book_key;

-- Digital downloads (bulk-download outliers excluded)
CREATE OR REPLACE VIEW v_digital_usage AS
SELECT d.full_date AS usage_date, d.year_num, d.quarter_label, d.month_label, d.month_name,
       dp.dept_code, dp.dept_name, ut.user_type, s.student_key, s.student_id_masked,
       r.resource_type, r.resource_title, f.download_count, f.duration_estimate, f.duration_imputed, f.department_key
FROM fact_digital_usage f
JOIN dim_date d               ON d.date_key = f.date_key
JOIN dim_department dp        ON dp.department_key = f.department_key
JOIN dim_user_type ut         ON ut.user_type_key = f.user_type_key
JOIN dim_student s            ON s.student_key = f.student_key
JOIN dim_digital_resource r   ON r.resource_key = f.resource_key
WHERE f.is_outlier = 0;

-- Room bookings
CREATE OR REPLACE VIEW v_room_bookings AS
SELECT f.booking_id, d.full_date AS booking_date, d.year_num, d.quarter_label, d.month_label, d.week_start_date,
       d.day_name, d.day_of_week, t.slot_code, t.slot_label, t.start_hour, t.day_part,
       r.room_code, r.branch_name, dp.dept_code, dp.dept_name, ut.user_type, p.purpose,
       s.student_id_masked, f.duration_hours, f.is_walk_in, f.department_key
FROM fact_room_booking f
JOIN dim_date d        ON d.date_key = f.date_key
JOIN dim_time_slot t   ON t.slot_key = f.slot_key
JOIN dim_room r        ON r.room_key = f.room_key
JOIN dim_department dp ON dp.department_key = f.department_key
JOIN dim_user_type ut  ON ut.user_type_key = f.user_type_key
JOIN dim_purpose p     ON p.purpose_key = f.purpose_key
JOIN dim_student s     ON s.student_key = f.student_key;

-- Pivot view: resource types (columns) x departments (rows)
CREATE OR REPLACE VIEW v_pivot_resource_by_department AS
SELECT dp.dept_name,
       (SELECT COUNT(*) FROM fact_book_loan l WHERE l.department_key = dp.department_key) AS physical_books,
       SUM(IF(r.resource_type = 'E-book',   f.download_count, 0)) AS ebooks,
       SUM(IF(r.resource_type = 'Journal',  f.download_count, 0)) AS journals,
       SUM(IF(r.resource_type = 'Article',  f.download_count, 0)) AS articles,
       SUM(IF(r.resource_type = 'Database', f.download_count, 0)) AS `databases`,
       (SELECT COUNT(*) FROM fact_room_booking b WHERE b.department_key = dp.department_key) AS room_bookings
FROM dim_department dp
LEFT JOIN fact_digital_usage f   ON f.department_key = dp.department_key AND f.is_outlier = 0
LEFT JOIN dim_digital_resource r ON r.resource_key = f.resource_key
WHERE dp.department_key > 0
GROUP BY dp.department_key, dp.dept_name;

-- ---------------------------------------------------------------- check
SELECT TABLE_NAME AS object, TABLE_TYPE AS kind FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'library_dw' AND TABLE_TYPE = 'VIEW' ORDER BY TABLE_NAME;
SELECT * FROM v_pivot_resource_by_department;
