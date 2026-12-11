-- =====================================================================
-- 01_create_database.sql
-- University Library Analytics Data Warehouse (MySQL / MariaDB - XAMPP)
-- Creates the two databases the project uses.
--   library_staging : landing area - raw copies of the source files,
--                     cleaned tables and the ETL log tables
--   library_dw      : the data warehouse - dimensions, facts, views
-- Running it again starts from scratch (both databases are dropped).
-- =====================================================================

DROP DATABASE IF EXISTS library_dw;
DROP DATABASE IF EXISTS library_staging;

-- utf8mb4 stores every character (accents, symbols, names in any language)
CREATE DATABASE library_staging
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE DATABASE library_dw
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SHOW DATABASES LIKE 'library%';
