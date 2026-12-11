# Step 2 - look at the raw source files before designing anything
import os
import pandas as pd

SRC = os.path.join(os.path.dirname(__file__), "..", "09_Source_Data")

books = pd.read_csv(os.path.join(SRC, "book_transactions.csv"), dtype=str)
rooms = pd.read_csv(os.path.join(SRC, "room_bookings.csv"), dtype=str)
students = pd.read_csv(os.path.join(SRC, "student_master.csv"), dtype=str)
# the Excel file has one sheet per period - read all data sheets and stack them
sheets = pd.read_excel(os.path.join(SRC, "digital_usage.xlsx"), sheet_name=None, dtype=str)
digital = pd.concat([df for name, df in sheets.items() if name != "README"], ignore_index=True)

for name, df in [("BOOKS", books), ("DIGITAL", digital), ("ROOMS", rooms), ("STUDENTS", students)]:
    print(f"\n===== {name}: {len(df)} rows, {df.shape[1]} columns")
    print(df.head(3).to_string())
    print("missing values per column:")
    print(df.isna().sum()[df.isna().sum() > 0].to_string() or "  none")
    print("fully duplicated rows:", df.duplicated().sum())

print("\n===== PROBLEMS TO FIX LATER")
print("Book department spellings:", sorted(books["Department"].dropna().unique())[:15])
print("Digital user types:", sorted(digital["UserType"].dropna().unique()))
print("Digital resource types:", sorted(digital["ResourceType"].dropna().unique()))
print("Room numbers:", sorted(rooms["RoomNumber"].dropna().unique())[:12])
print("Time slots:", sorted(rooms["TimeSlot"].dropna().unique())[:12])
print("Checkout date examples:", books["CheckoutDate"].sample(8, random_state=1).tolist())
