# =====================================================================
# security_tests.ps1 - proves every RBAC rule works (run from LibraryDW folder)
#   powershell -ExecutionPolicy Bypass -File 07_Security_Documentation\security_tests.ps1
# Lines marked EXPECT DENIED must print an ERROR - that is the test passing.
# =====================================================================
$mysql = "C:\xampp\mysql\bin\mysql.exe"

function Test-As($title, $user, $pass, $sql) {
    Write-Host ""
    Write-Host "=== $title" -ForegroundColor Cyan
    & $mysql -u $user "--password=$pass" library_dw -e $sql 2>&1 | ForEach-Object { "$_" }
}

Test-As "1. head_cs sees ONLY Computer Science"            "head_cs"  'HeadCS#2026!'  "SELECT dept_name, COUNT(*) AS loans FROM v_dept_book_loans GROUP BY dept_name;"
Test-As "2. head_eng sees ONLY Engineering (same view!)"   "head_eng" 'HeadENG#2026!' "SELECT dept_name, COUNT(*) AS loans FROM v_dept_book_loans GROUP BY dept_name;"
Test-As "3. head_cs reads a base table - EXPECT DENIED"     "head_cs"  'HeadCS#2026!'  "SELECT COUNT(*) FROM fact_book_loan;"
Test-As "4. head_cs reads the all-departments view - EXPECT DENIED" "head_cs" 'HeadCS#2026!' "SELECT COUNT(*) FROM v_book_loans;"
Test-As "5. analyst reads everything, StudentID masked"    "analyst_jane" 'Analyst#2026!' "SELECT student_key, student_id_masked, student_level FROM dim_student WHERE student_key BETWEEN 1 AND 3;"
Test-As "6. analyst reads encrypted ID column - EXPECT DENIED" "analyst_jane" 'Analyst#2026!' "SELECT student_id_enc FROM dim_student LIMIT 1;"
Test-As "7. analyst deletes data - EXPECT DENIED"           "analyst_jane" 'Analyst#2026!' "DELETE FROM fact_book_loan WHERE loan_key = 1;"
Test-As "8. analyst reveals a StudentID - EXPECT DENIED"    "analyst_jane" 'Analyst#2026!' "CALL sp_reveal_student_id(1, 'checking overdue book');"
Test-As "9. analyst reads the encryption key - EXPECT DENIED" "analyst_jane" 'Analyst#2026!' "SELECT * FROM library_secure.sec_key;"
Test-As "10. admin reveal without a reason - EXPECT DENIED" "dw_admin" 'Admin#2026!' "CALL sp_reveal_student_id(1, 'x');"
Test-As "11. admin reveal with a reason - works, audited"   "dw_admin" 'Admin#2026!' "CALL sp_reveal_student_id(1, 'Overdue book follow-up, ticket 42');"
Test-As "12. ETL account drops a table - EXPECT DENIED"     "etl_service" 'Etl#2026!' "DROP TABLE dim_room;"

Write-Host ""
Write-Host "=== 13. Audit log (as root): who logged in, revealed, loaded" -ForegroundColor Cyan
& $mysql -u root library_dw -e "SELECT action, db_user, COUNT(*) AS events, MAX(event_time) AS last_time FROM audit_log GROUP BY action, db_user ORDER BY action, db_user;"
Write-Host ""
Write-Host "=== 14. Data-access log (as root): last statements run by users" -ForegroundColor Cyan
& $mysql -u root library_dw -e "SELECT event_time, db_user, LEFT(statement, 70) AS statement FROM v_audit_data_access ORDER BY event_time DESC LIMIT 8;"
