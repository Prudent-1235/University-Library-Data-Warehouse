# =====================================================================
# rebuild_all.ps1 - builds the whole Library Data Warehouse from scratch, in the right order
#   powershell -ExecutionPolicy Bypass -File rebuild_all.ps1        (run from the LibraryDW folder)
# Stops at the first error and says which step failed.
#   0  check / repair MariaDB system tables (XAMPP sometimes damages them)
#   1  databases, staging, dimensions, facts, indexes + views   (root)
#   2  first ETL load                                           (root)
#   3  security: roles, users, department views, encryption, audit (root)
#   4  ETL full + incremental as etl_service (encrypts StudentIDs)
#   5  security tests
#   6  business questions + OLAP demo -> text files
#   7  dashboards -> 06_Dashboards\data\dw_data.js  (open 06_Dashboards\index.html)
# =====================================================================
$ErrorActionPreference = "Stop"
$mysql      = "C:\xampp\mysql\bin\mysql.exe"
$mysqlcheck = "C:\xampp\mysql\bin\mysqlcheck.exe"
$root       = $PSScriptRoot
Set-Location $root

function Step($text) { Write-Host ""; Write-Host "===== $text" -ForegroundColor Cyan }
function Check($what) {
    if ($LASTEXITCODE -ne 0) { Write-Host "FAILED at: $what" -ForegroundColor Red; Set-Location $root; exit 1 }
    Write-Host "   ok - $what" -ForegroundColor Green
}
function RunSql($folder, $file) {
    Push-Location (Join-Path $root $folder)
    & $mysql -u root -e "source $file"
    $code = $LASTEXITCODE
    Pop-Location
    $global:LASTEXITCODE = $code
    Check "$folder\$file"
}

Step "0. Check MariaDB system tables (auto-repair if damaged)"
& $mysqlcheck -u root --auto-repair --check --databases mysql | Out-Null
Check "system tables"

Step "1. Create databases, tables, indexes and views (root)"
RunSql "03_Database_Files" "01_create_database.sql"
RunSql "03_Database_Files" "02_create_staging_tables.sql"
RunSql "03_Database_Files" "03_create_dimension_tables.sql"
RunSql "03_Database_Files" "04_create_fact_tables.sql"
RunSql "03_Database_Files" "05_create_indexes.sql"

Step "2. First ETL load (root)"
$env:DW_USER = "root"
Remove-Item Env:DW_PASSWORD -ErrorAction SilentlyContinue
Remove-Item Env:DW_SSL -ErrorAction SilentlyContinue
python 04_ETL_Files\etl_script.py --mode full
Check "ETL full load as root"

Step "3. Security setup (roles, users, department views, encryption, audit)"
RunSql "07_Security_Documentation" "security_setup.sql"

Step "4. ETL as etl_service (least privilege; encrypts StudentIDs)"
$env:DW_USER = "etl_service"
$env:DW_PASSWORD = 'Etl#2026!'
python 04_ETL_Files\etl_script.py --mode full
Check "ETL full load as etl_service"
python 04_ETL_Files\etl_script.py --mode incremental --delta-books 09_Source_Data\incremental\book_transactions_delta.csv
Check "ETL incremental load (December delta)"

Step "5. Security tests (lines marked EXPECT DENIED must show an ERROR)"
powershell -ExecutionPolicy Bypass -File 07_Security_Documentation\security_tests.ps1
$global:LASTEXITCODE = 0

Step "6. Business questions and OLAP demo -> 05_Analytics_Package\*.txt"
Push-Location 05_Analytics_Package
& $mysql -u root -t library_dw -e "source business_queries.sql" > query_output.txt
$code = $LASTEXITCODE
& $mysql -u root -t library_dw -e "source olap_operations_demo.sql" > olap_output.txt
if ($LASTEXITCODE -ne 0) { $code = $LASTEXITCODE }
Pop-Location
$global:LASTEXITCODE = $code
Check "query_output.txt and olap_output.txt"

Step "7. Dashboards (export the data for 06_Dashboards\index.html)"
python 06_Dashboards\build_dashboard.py --baseline
Check "06_Dashboards\data\dw_data.js"

Write-Host ""
Write-Host "ALL STEPS COMPLETED" -ForegroundColor Green
Write-Host "Open 06_Dashboards\index.html (double-click, or Live Server in VS Code) - login dw_admin / Admin#2026!"
Write-Host "Backups: see README.md section 12 (python 07_Security_Documentation\backup_restore.py full)"
