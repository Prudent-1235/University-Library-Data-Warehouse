-- =====================================================================
-- olap_operations_demo.sql
-- University Library Analytics DW (MySQL / MariaDB - XAMPP)
-- The five OLAP operations, each followed by a VERIFY query that proves
-- the numbers are right (detail adds up to summary, view matches fact).
--
--   OLAP 1  DRILL-DOWN  Year -> Quarter -> Month -> Day       (all services)
--   OLAP 2  ROLL-UP     Day -> Week -> Month                  (room bookings)
--   OLAP 3  SLICE       one dimension fixed: Q1 2024          (all services)
--   OLAP 4  DICE        several dimensions fixed:             (digital)
--                       Engineering x students x March
--   OLAP 5  PIVOT       resource types as columns x departments as rows
--
-- Run all (from 05_Analytics_Package):
--   mysql -u root -t library_dw -e "source olap_operations_demo.sql" > olap_output.txt
-- Or open in phpMyAdmin > library_dw > SQL / Import.
-- Every block starts with a title row, so the output reads in order.
-- Safe to run any time: read-only (SELECT only).
-- =====================================================================
USE library_dw;


-- #####################################################################
-- OLAP 1 - DRILL-DOWN : Year -> Quarter -> Month -> Day
-- Each step: WHERE opens one box, GROUP BY shows the next finer level.
-- #####################################################################
SELECT '=== OLAP 1a  DRILL-DOWN  level 1: YEAR ===' AS step;
SELECT year_num, SUM(usage_count) AS total_usage
FROM v_usage
GROUP BY year_num
ORDER BY year_num;

SELECT '=== OLAP 1b  DRILL-DOWN  level 2: QUARTERS of 2025 ===' AS step;
SELECT quarter_label,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings,
       SUM(usage_count)                                   AS total_usage
FROM v_usage
WHERE year_num = 2025
GROUP BY quarter_label
ORDER BY quarter_label;

SELECT '=== OLAP 1c  DRILL-DOWN  level 3: MONTHS of 2025-Q1 ===' AS step;
SELECT month_label,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings,
       SUM(usage_count)                                   AS total_usage
FROM v_usage
WHERE quarter_label = '2025-Q1'
GROUP BY month_label
ORDER BY month_label;

SELECT '=== OLAP 1d  DRILL-DOWN  level 4: DAYS of March 2025 ===' AS step;
SELECT full_date, day_name,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings,
       SUM(usage_count)                                   AS total_usage
FROM v_usage
WHERE month_label = '2025-03'
GROUP BY full_date, day_name
ORDER BY full_date;

SELECT '=== OLAP 1e  DRILL-DOWN  all levels in one query (WITH ROLLUP) ===' AS step;
-- ROLLUP adds a subtotal row when each level ends; on that row the finer
-- columns are NULL, so the first NULL column names the level.
SELECT CASE WHEN year_num IS NULL      THEN 'Grand total'
            WHEN quarter_label IS NULL THEN 'Year'
            WHEN month_label IS NULL   THEN 'Quarter'
            ELSE 'Month' END AS level,
       year_num, quarter_label, month_label, total_usage
FROM (SELECT year_num, quarter_label, month_label, SUM(usage_count) AS total_usage
      FROM v_usage
      GROUP BY year_num, quarter_label, month_label WITH ROLLUP) r;

SELECT '=== OLAP 1f  VERIFY drill-down: each level adds up to the level above ===' AS step;
SELECT 'year 2025'                 AS check_item, SUM(usage_count) AS total FROM v_usage WHERE year_num = 2025
UNION ALL SELECT 'sum of 2025 quarters', SUM(t) FROM (SELECT SUM(usage_count) t FROM v_usage WHERE year_num = 2025 GROUP BY quarter_label) q
UNION ALL SELECT 'quarter 2025-Q1',      SUM(usage_count) FROM v_usage WHERE quarter_label = '2025-Q1'
UNION ALL SELECT 'sum of Q1 months',     SUM(t) FROM (SELECT SUM(usage_count) t FROM v_usage WHERE quarter_label = '2025-Q1' GROUP BY month_label) m
UNION ALL SELECT 'month 2025-03',        SUM(usage_count) FROM v_usage WHERE month_label = '2025-03'
UNION ALL SELECT 'sum of March days',    SUM(t) FROM (SELECT SUM(usage_count) t FROM v_usage WHERE month_label = '2025-03' GROUP BY full_date) d;

SELECT '=== OLAP 1g  VERIFY drill-down: summary fact = detail fact (book loans, March 2025) ===' AS step;
SELECT 'v_usage (summary fact)'   AS source, SUM(usage_count) AS loans
FROM v_usage WHERE month_label = '2025-03' AND service_type = 'Physical'
UNION ALL
SELECT 'fact_book_loan (detail)', COUNT(*)
FROM fact_book_loan WHERE checkout_date_key BETWEEN 20250301 AND 20250331;


-- #####################################################################
-- OLAP 2 - ROLL-UP : Day -> Week -> Month   (study-room bookings)
-- week_start_date = Monday of the week, so weeks that cross a month
-- boundary are still counted once.
-- #####################################################################
SELECT '=== OLAP 2a  ROLL-UP  level 1: DAYS (week of 3 March 2025) ===' AS step;
SELECT booking_date, day_name, COUNT(*) AS bookings, SUM(duration_hours) AS hours
FROM v_room_bookings
WHERE booking_date BETWEEN '2025-03-03' AND '2025-03-09'
GROUP BY booking_date, day_name
ORDER BY booking_date;

SELECT '=== OLAP 2b  ROLL-UP  level 2: WEEKS touching March 2025 ===' AS step;
SELECT week_start_date, COUNT(*) AS bookings, SUM(duration_hours) AS hours
FROM v_room_bookings
WHERE month_label = '2025-03'
GROUP BY week_start_date
ORDER BY week_start_date;

SELECT '=== OLAP 2c  ROLL-UP  level 3: MONTHS (all) ===' AS step;
SELECT month_label, COUNT(*) AS bookings, SUM(duration_hours) AS hours,
       ROUND(COUNT(*) / COUNT(DISTINCT booking_date), 1) AS avg_bookings_per_day
FROM v_room_bookings
GROUP BY month_label
ORDER BY month_label;

SELECT '=== OLAP 2d  VERIFY roll-up: days = week, and weeks = months = fact table ===' AS step;
SELECT 'days of week 2025-03-03'  AS check_item, SUM(n) AS total
FROM (SELECT COUNT(*) n FROM v_room_bookings WHERE week_start_date = '2025-03-03' GROUP BY booking_date) x
UNION ALL SELECT 'week 2025-03-03',         COUNT(*) FROM v_room_bookings WHERE week_start_date = '2025-03-03'
UNION ALL SELECT 'all weeks (whole data)',  SUM(n) FROM (SELECT COUNT(*) n FROM v_room_bookings GROUP BY week_start_date) w
UNION ALL SELECT 'all months (whole data)', SUM(n) FROM (SELECT COUNT(*) n FROM v_room_bookings GROUP BY month_label) m
UNION ALL SELECT 'fact_room_booking rows',  COUNT(*) FROM fact_room_booking;


-- #####################################################################
-- OLAP 3 - SLICE : fix ONE dimension to ONE value (time = 2024-Q1)
-- The other dimensions (department, service) stay fully visible.
-- #####################################################################
SELECT '=== OLAP 3a  SLICE  time = 2024-Q1, by department and service ===' AS step;
SELECT dept_name,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings,
       SUM(usage_count)                                   AS total_usage
FROM v_usage
WHERE quarter_label = '2024-Q1'
GROUP BY dept_name
ORDER BY total_usage DESC;

SELECT '=== OLAP 3b  VERIFY slice: departments add up to the quarter; loans match the fact table ===' AS step;
SELECT 'sum of departments in slice' AS check_item, SUM(t) AS total
FROM (SELECT SUM(usage_count) t FROM v_usage WHERE quarter_label = '2024-Q1' GROUP BY dept_name) s
UNION ALL SELECT 'quarter 2024-Q1 total (from drill-down level)', SUM(usage_count) FROM v_usage WHERE quarter_label = '2024-Q1'
UNION ALL SELECT 'book loans in slice',  SUM(usage_count) FROM v_usage WHERE quarter_label = '2024-Q1' AND service_type = 'Physical'
UNION ALL SELECT 'fact_book_loan Jan-Mar 2024', COUNT(*) FROM fact_book_loan WHERE checkout_date_key BETWEEN 20240101 AND 20240331;


-- #####################################################################
-- OLAP 4 - DICE : fix SEVERAL dimensions at once -> a smaller sub-cube
--   department = Engineering, user type = students (UG + Graduate),
--   service = digital, month = March (both years)
-- #####################################################################
SELECT '=== OLAP 4a  DICE  Engineering x students x March, digital downloads ===' AS step;
SELECT year_num, user_type, resource_type, SUM(download_count) AS downloads
FROM v_digital_usage
WHERE dept_code = 'ENG'
  AND user_type IN ('Undergraduate', 'Graduate')
  AND month_name = 'March'
GROUP BY year_num, user_type, resource_type
ORDER BY year_num, user_type, resource_type;

SELECT '=== OLAP 4b  VERIFY dice: same sub-cube computed straight from the fact table ===' AS step;
SELECT 'dice result (view)' AS source, SUM(download_count) AS downloads
FROM v_digital_usage
WHERE dept_code = 'ENG' AND user_type IN ('Undergraduate', 'Graduate') AND month_name = 'March'
UNION ALL
SELECT 'fact_digital_usage + keys', SUM(f.download_count)
FROM fact_digital_usage f
JOIN dim_date d ON d.date_key = f.date_key
WHERE f.department_key = (SELECT department_key FROM dim_department WHERE dept_code = 'ENG')
  AND f.user_type_key IN (1, 2)
  AND d.month_num = 3
  AND f.is_outlier = 0
UNION ALL
SELECT 'all Engineering downloads (bigger cube)', SUM(download_count)
FROM v_digital_usage WHERE dept_code = 'ENG';


-- #####################################################################
-- OLAP 5 - PIVOT : rotate the cube - resource types become COLUMNS,
-- departments are ROWS (SUM(IF(...)) per column, no PIVOT keyword needed)
-- #####################################################################
SELECT '=== OLAP 5a  PIVOT  long format (before pivot): department x resource type rows ===' AS step;
SELECT dept_name, resource_type, SUM(download_count) AS downloads
FROM v_digital_usage
WHERE dept_code <> 'UNK'
GROUP BY dept_name, resource_type
ORDER BY dept_name, resource_type;

SELECT '=== OLAP 5b  PIVOT  wide format (after pivot): one row per department ===' AS step;
SELECT * FROM v_pivot_resource_by_department ORDER BY physical_books DESC;

SELECT '=== OLAP 5c  VERIFY pivot: column totals = fact table totals ===' AS step;
SELECT 'physical_books column'  AS check_item, SUM(physical_books) AS total FROM v_pivot_resource_by_department
UNION ALL SELECT 'fact_book_loan (known depts)', COUNT(*) FROM fact_book_loan WHERE department_key > 0
UNION ALL SELECT 'ebooks+journals+articles+databases columns', SUM(ebooks + journals + articles + `databases`) FROM v_pivot_resource_by_department
UNION ALL SELECT 'fact_digital_usage (known depts, no outliers)', SUM(download_count) FROM fact_digital_usage WHERE department_key > 0 AND is_outlier = 0
UNION ALL SELECT 'room_bookings column', SUM(room_bookings) FROM v_pivot_resource_by_department
UNION ALL SELECT 'fact_room_booking (known depts)', COUNT(*) FROM fact_room_booking WHERE department_key > 0;

SELECT '=== END - all five OLAP operations shown and verified ===' AS step;
