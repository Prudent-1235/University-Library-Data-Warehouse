-- =====================================================================
-- business_queries.sql  -  University Library Analytics DW (MySQL / MariaDB - XAMPP)
-- Answers the business questions of the project brief (Section 2 and 5).
-- Run as analyst_jane (read-only role).
--
--  Level 1 - Basic reporting        Q1  Monthly usage trends
--                                   Q2  Department ranking
--                                   Q3  Peak times for study rooms
--                                   Q4  Top 10 books and top 10 journals
--                                   Q5  Average loan duration by department and category
--  Level 2 - OLAP operations        Q6  Drill-down  Year > Quarter > Month > Day
--                                   Q7  Roll-up     Day > Week > Month
--                                   Q8  Slice       Q1 2024 only
--                                   Q9  Dice        Engineering students' downloads in March
--                                   Q10 Pivot       Resource types x departments
--  Level 3 - Advanced (bonus)       Q11 Correlation  Q12 Forecast  Q13 Anomaly detection
--  Committee questions (Section 2)  Q14 Digital vs physical  Q15 Undergraduate vs graduate
--                                   Q16 Most popular rooms and why
-- =====================================================================
USE library_dw;

-- =====================================================================
-- Q1. MONTHLY USAGE TRENDS - physical books vs digital downloads vs room bookings,
--     with month-over-month change (LAG window function)
-- =====================================================================
WITH m AS (
    SELECT month_label,
           SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
           SUM(IF(service_type = 'Digital',  usage_count, 0)) AS digital_downloads,
           SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings
    FROM v_usage
    GROUP BY month_label)
SELECT month_label, book_loans, digital_downloads, room_bookings,
       ROUND(100 * (book_loans        - LAG(book_loans)        OVER w) / LAG(book_loans)        OVER w, 1) AS loans_change_pct,
       ROUND(100 * (digital_downloads - LAG(digital_downloads) OVER w) / LAG(digital_downloads) OVER w, 1) AS downloads_change_pct,
       ROUND(100 * (room_bookings     - LAG(room_bookings)     OVER w) / LAG(room_bookings)     OVER w, 1) AS bookings_change_pct
FROM m
WINDOW w AS (ORDER BY month_label)
ORDER BY month_label;

-- =====================================================================
-- Q2. DEPARTMENT ANALYSIS - rank departments by total library resource usage.
-- A loan and a download are not the same size, so each service is first turned into the
-- department's share of that service; the ranking uses the average share (RANK window function).
-- =====================================================================
WITH d AS (
    SELECT dept_name,
           SUM(IF(service_type = 'Physical', usage_count, 0)) AS loans,
           SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
           SUM(IF(service_type = 'Room',     usage_count, 0)) AS bookings
    FROM v_usage
    WHERE dept_code <> 'UNK'
    GROUP BY dept_name)
SELECT RANK() OVER (ORDER BY usage_share_pct DESC) AS usage_rank, dept_name, loans, downloads, bookings, usage_share_pct
FROM (SELECT dept_name, loans, downloads, bookings,
             ROUND(100 * (loans / SUM(loans) OVER () + downloads / SUM(downloads) OVER () + bookings / SUM(bookings) OVER ()) / 3, 1) AS usage_share_pct
      FROM d) x
ORDER BY usage_rank;

-- =====================================================================
-- Q3. PEAK TIMES - busiest days and hours for study room bookings (heat-map table)
-- =====================================================================
SELECT slot_label,
       SUM(day_of_week = 1) AS mon, SUM(day_of_week = 2) AS tue, SUM(day_of_week = 3) AS wed,
       SUM(day_of_week = 4) AS thu, SUM(day_of_week = 5) AS fri, SUM(day_of_week = 6) AS sat,
       SUM(day_of_week = 7) AS sun, COUNT(*) AS total
FROM v_room_bookings
WHERE start_hour IS NOT NULL
GROUP BY slot_label, start_hour
ORDER BY start_hour;

-- =====================================================================
-- Q4a. POPULAR RESOURCES - top 10 borrowed books
-- =====================================================================
SELECT RANK() OVER (ORDER BY COUNT(*) DESC) AS book_rank, isbn, book_category,
       COUNT(*) AS loans
FROM v_book_loans
WHERE isbn <> '0000000000000'
GROUP BY isbn, book_category
ORDER BY loans DESC
LIMIT 10;

-- Q4b. POPULAR RESOURCES - top 10 downloaded journals
SELECT RANK() OVER (ORDER BY SUM(download_count) DESC) AS journal_rank, resource_title AS journal,
       SUM(download_count) AS downloads
FROM v_digital_usage
WHERE resource_type = 'Journal'
GROUP BY resource_title
ORDER BY downloads DESC
LIMIT 10;

-- =====================================================================
-- Q5. EFFICIENCY - average loan duration by department and book category
-- Only returned books have a duration. WITH ROLLUP adds department subtotals and a grand total.
-- On a ROLLUP row the rolled-up column is NULL; the outer SELECT turns those NULLs into labels
-- (done outside the GROUP BY so it works the same on MySQL and MariaDB).
-- =====================================================================
SELECT IF(dept_name IS NULL, 'ALL DEPARTMENTS', dept_name)       AS department,
       IF(book_category IS NULL, 'All categories', book_category) AS book_category,
       returned_loans, avg_loan_days, min_days, max_days
FROM (SELECT dept_name, book_category,
             COUNT(*)                          AS returned_loans,
             ROUND(AVG(loan_duration_days), 1) AS avg_loan_days,
             MIN(loan_duration_days)           AS min_days,
             MAX(loan_duration_days)           AS max_days
      FROM v_book_loans
      WHERE is_returned = 1
      GROUP BY dept_name, book_category WITH ROLLUP) r;

-- =====================================================================
-- Q6. DRILL-DOWN - Year -> Quarter -> Month -> Day
-- (the brief says "yearly revenue"; the library has no revenue, so the measure is usage)
-- =====================================================================
-- Q6 step 1: year
SELECT year_num, SUM(usage_count) AS total_usage
FROM v_usage GROUP BY year_num ORDER BY year_num;

-- Q6 step 2: drill into 2025 by quarter
SELECT quarter_label,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings
FROM v_usage WHERE year_num = 2025 GROUP BY quarter_label ORDER BY quarter_label;

-- Q6 step 3: drill into 2025-Q1 by month
SELECT month_label,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings
FROM v_usage WHERE quarter_label = '2025-Q1' GROUP BY month_label ORDER BY month_label;

-- Q6 step 4: drill into March 2025 by day
SELECT full_date, day_name,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings
FROM v_usage WHERE month_label = '2025-03' GROUP BY full_date, day_name ORDER BY full_date;

-- Q6 all levels in one query with WITH ROLLUP.
-- ROLLUP adds a subtotal row each time a level ends; on that row the finer columns are NULL,
-- so the first NULL column tells which level the row is.
SELECT CASE WHEN year_num IS NULL      THEN 'Grand total'
            WHEN quarter_label IS NULL THEN 'Year'
            WHEN month_label IS NULL   THEN 'Quarter'
            ELSE 'Month' END AS level,
       year_num, quarter_label, month_label, total_usage
FROM (SELECT year_num, quarter_label, month_label, SUM(usage_count) AS total_usage
      FROM v_usage
      GROUP BY year_num, quarter_label, month_label WITH ROLLUP) r;

-- =====================================================================
-- Q7. ROLL-UP - daily room bookings -> weekly and monthly summaries
-- =====================================================================
-- Q7 step 1: daily
SELECT booking_date, COUNT(*) AS bookings, SUM(duration_hours) AS hours
FROM v_room_bookings GROUP BY booking_date ORDER BY booking_date;

-- Q7 step 2: weekly (week starts Monday)
SELECT week_start_date, COUNT(*) AS bookings, SUM(duration_hours) AS hours
FROM v_room_bookings GROUP BY week_start_date ORDER BY week_start_date;

-- Q7 step 3: monthly
SELECT month_label, COUNT(*) AS bookings, SUM(duration_hours) AS hours,
       ROUND(COUNT(*) / COUNT(DISTINCT booking_date), 1) AS avg_bookings_per_day
FROM v_room_bookings GROUP BY month_label ORDER BY month_label;

-- =====================================================================
-- Q8. SLICING - one dimension fixed: Q1 2024 only
-- =====================================================================
SELECT dept_name,
       SUM(IF(service_type = 'Physical', usage_count, 0)) AS book_loans,
       SUM(IF(service_type = 'Digital',  usage_count, 0)) AS downloads,
       SUM(IF(service_type = 'Room',     usage_count, 0)) AS room_bookings
FROM v_usage
WHERE quarter_label = '2024-Q1'
GROUP BY dept_name
ORDER BY book_loans DESC;

-- =====================================================================
-- Q9. DICING - several dimensions fixed at once:
--     department = Engineering, user = students, service = digital, month = March
-- =====================================================================
SELECT year_num, user_type, resource_type, SUM(download_count) AS downloads
FROM v_digital_usage
WHERE dept_code = 'ENG'
  AND user_type IN ('Undergraduate', 'Graduate')
  AND month_name = 'March'
GROUP BY year_num, user_type, resource_type
ORDER BY year_num, user_type, resource_type;

-- =====================================================================
-- Q10. PIVOT - resource types (columns) across departments (rows)
-- =====================================================================
SELECT * FROM v_pivot_resource_by_department ORDER BY physical_books DESC;

-- =====================================================================
-- Q11. CORRELATION (bonus) - do students who borrow more books also download more journals?
-- Pearson correlation coefficient r computed with SUM/AVG (MySQL / MariaDB have no CORR function).
-- r near 0 = no relation, near +1 = strong positive relation.
-- =====================================================================
WITH loans AS (SELECT student_key, COUNT(*) AS n FROM fact_book_loan GROUP BY student_key),
journals AS (SELECT f.student_key, SUM(f.download_count) AS n
             FROM fact_digital_usage f JOIN dim_digital_resource r ON r.resource_key = f.resource_key
             WHERE r.resource_type = 'Journal' AND f.is_outlier = 0 GROUP BY f.student_key),
s AS (SELECT st.student_key, COALESCE(l.n, 0) AS loans, COALESCE(j.n, 0) AS journals
      FROM dim_student st
      LEFT JOIN loans l    ON l.student_key = st.student_key
      LEFT JOIN journals j ON j.student_key = st.student_key
      WHERE st.student_key > 0),
a AS (SELECT AVG(loans) mx, AVG(journals) my FROM s)
SELECT COUNT(*) AS students,
       ROUND(SUM((loans - mx) * (journals - my)) / SQRT(SUM(POW(loans - mx, 2)) * SUM(POW(journals - my, 2))), 2) AS correlation_r
FROM s CROSS JOIN a;

-- =====================================================================
-- Q12. PREDICTIVE INSIGHTS (bonus) - forecast next 3 months with a linear trend
-- (least squares: slope = (n*Sxy - Sx*Sy) / (n*Sxx - Sx^2))
-- =====================================================================
WITH m AS (
    SELECT service_type, month_label, SUM(usage_count) AS y,
           DENSE_RANK() OVER (PARTITION BY service_type ORDER BY month_label) AS x
    FROM v_usage GROUP BY service_type, month_label),
fit AS (
    SELECT service_type, COUNT(*) n, MAX(x) last_x,
           (COUNT(*) * SUM(x * y) - SUM(x) * SUM(y)) / (COUNT(*) * SUM(x * x) - SUM(x) * SUM(x)) AS slope,
           AVG(y) - (COUNT(*) * SUM(x * y) - SUM(x) * SUM(y)) / (COUNT(*) * SUM(x * x) - SUM(x) * SUM(x)) * AVG(x) AS intercept
    FROM m GROUP BY service_type),
h AS (SELECT 1 AS k UNION ALL SELECT 2 UNION ALL SELECT 3)
SELECT f.service_type,
       DATE_FORMAT(DATE_ADD('2025-11-01', INTERVAL h.k MONTH), '%Y-%m') AS forecast_month,
       ROUND(f.intercept + f.slope * (f.last_x + h.k)) AS forecast_usage,
       IF(f.slope > 0, 'Growing', 'Declining') AS trend
FROM fit f CROSS JOIN h
ORDER BY f.service_type, forecast_month;

-- =====================================================================
-- Q13. ANOMALY DETECTION (bonus) - weekdays with unusually low or high book loans
-- Compares each day with the average of the previous 20 weekdays (z-score).
-- |z| > 2.5 = unusual; several unusual days in a row point to a real problem.
-- =====================================================================
WITH daily AS (
    SELECT d.full_date, d.day_name,
           COALESCE((SELECT SUM(u.usage_count) FROM library_usage_fact u
                     WHERE u.date_key = d.date_key AND u.service_type = 'Physical'), 0) AS loans
    FROM dim_date d
    WHERE d.full_date BETWEEN '2024-01-01' AND '2025-11-30' AND d.is_weekend = 0),
scored AS (
    SELECT *, AVG(loans)    OVER w AS expected,
              STDDEV(loans) OVER w AS sd
    FROM daily
    WINDOW w AS (ORDER BY full_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING))
SELECT full_date, day_name, loans, ROUND(expected, 1) AS expected_loans,
       ROUND((loans - expected) / sd, 1) AS z_score,
       IF(loans < expected, 'Unusual drop', 'Unusual peak') AS finding
FROM scored
WHERE full_date >= '2024-02-01' AND ABS((loans - expected) / sd) > 2.5
ORDER BY full_date;

-- =====================================================================
-- Q14. ARE DIGITAL RESOURCES REPLACING PHYSICAL BOOKS?
-- Same months compared year over year (removes holiday and exam effects).
-- =====================================================================
SELECT month_name,
       SUM(IF(service_type = 'Physical' AND year_num = 2024, usage_count, 0)) AS loans_2024,
       SUM(IF(service_type = 'Physical' AND year_num = 2025, usage_count, 0)) AS loans_2025,
       SUM(IF(service_type = 'Digital'  AND year_num = 2024, usage_count, 0)) AS downloads_2024,
       SUM(IF(service_type = 'Digital'  AND year_num = 2025, usage_count, 0)) AS downloads_2025
FROM v_usage
WHERE MONTH(full_date) <= 11
GROUP BY MONTH(full_date), month_name
ORDER BY MONTH(full_date);

-- =====================================================================
-- Q15. UNDERGRADUATE vs GRADUATE usage patterns (per student, so group size does not bias)
-- =====================================================================
SELECT st.student_level,
       COUNT(*) AS students,
       ROUND(SUM(COALESCE(l.loans, 0)) / COUNT(*), 1)        AS loans_per_student,
       ROUND(SUM(l.total_days) / SUM(l.returned), 1)         AS avg_loan_days,
       ROUND(SUM(COALESCE(g.downloads, 0)) / COUNT(*), 1)    AS downloads_per_student,
       ROUND(SUM(COALESCE(b.bookings, 0)) / COUNT(*), 1)     AS room_bookings_per_student
FROM dim_student st
LEFT JOIN (SELECT student_key, COUNT(*) loans, SUM(loan_duration_days) total_days, SUM(is_returned) returned
           FROM fact_book_loan GROUP BY student_key) l ON l.student_key = st.student_key
LEFT JOIN (SELECT student_key, SUM(download_count) downloads FROM fact_digital_usage
           WHERE is_outlier = 0 GROUP BY student_key) g ON g.student_key = st.student_key
LEFT JOIN (SELECT student_key, COUNT(*) bookings FROM fact_room_booking GROUP BY student_key) b ON b.student_key = st.student_key
WHERE st.student_key > 0
GROUP BY st.student_level;

-- =====================================================================
-- Q16. WHICH STUDY ROOMS ARE MOST POPULAR - AND WHY?
-- Popularity plus the main reason people book the room and its busiest time.
-- =====================================================================
WITH r AS (
    SELECT room_code, COUNT(*) AS bookings, SUM(duration_hours) AS hours,
           ROUND(100 * AVG(purpose IN ('Group Project', 'Meeting', 'Presentation Practice', 'Tutoring')), 0) AS group_use_pct
    FROM v_room_bookings GROUP BY room_code),
p AS (
    SELECT room_code, purpose, ROW_NUMBER() OVER (PARTITION BY room_code ORDER BY COUNT(*) DESC) AS rn
    FROM v_room_bookings GROUP BY room_code, purpose),
t AS (
    SELECT room_code, day_part, ROW_NUMBER() OVER (PARTITION BY room_code ORDER BY COUNT(*) DESC) AS rn
    FROM v_room_bookings GROUP BY room_code, day_part)
SELECT RANK() OVER (ORDER BY r.bookings DESC) AS room_rank, r.room_code, r.bookings, r.hours,
       p.purpose AS main_purpose, t.day_part AS busiest_time, r.group_use_pct
FROM r JOIN p ON p.room_code = r.room_code AND p.rn = 1
       JOIN t ON t.room_code = r.room_code AND t.rn = 1
ORDER BY room_rank;
