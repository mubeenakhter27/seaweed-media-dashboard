#!/usr/bin/env python3
"""Build client migration plan workbook + CSV exports."""

import csv
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.chart.label import DataLabelList
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.utils.dataframe import dataframe_to_rows
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.formatting.rule import FormulaRule
from openpyxl.chart.series import DataPoint
from openpyxl.drawing.fill import PatternFillProperties, ColorChoice
from openpyxl.chart.shapes import GraphicalProperties
from openpyxl.drawing.line import ColorChoice as LineColorChoice
from copy import copy

OUT = Path(__file__).resolve().parent
XLSX = OUT / "Google_to_OwnServer_Migration_Plan.xlsx"

# Styles
ARIAL = "Arial"
TITLE = Font(name=ARIAL, size=18, bold=True, color="FFFFFF")
H2 = Font(name=ARIAL, size=13, bold=True, color="0F1720")
H3 = Font(name=ARIAL, size=11, bold=True, color="0F1720")
BODY = Font(name=ARIAL, size=10, color="0F1720")
BODY_B = Font(name=ARIAL, size=10, bold=True, color="0F1720")
WHITE = Font(name=ARIAL, size=10, bold=True, color="FFFFFF")
INPUT_FONT = Font(name=ARIAL, size=10, color="0000FF")  # blue inputs
LINK_FONT = Font(name=ARIAL, size=10, color="008000")  # green cross-sheet
MUTED = Font(name=ARIAL, size=9, italic=True, color="5B6B7A")
HEADER_FILL = PatternFill("solid", fgColor="1B3A32")
PHASE_FILL = PatternFill("solid", fgColor="2AA876")
PANEL = PatternFill("solid", fgColor="F4F7F6")
YELLOW = PatternFill("solid", fgColor="FFFF00")
ALT = PatternFill("solid", fgColor="E8F3EE")
WHITE_FILL = PatternFill("solid", fgColor="FFFFFF")
ORANGE = PatternFill("solid", fgColor="F4C430")
RED_FILL = PatternFill("solid", fgColor="F4D6D6")
THIN = Border(
    left=Side(style="thin", color="C5D0C9"),
    right=Side(style="thin", color="C5D0C9"),
    top=Side(style="thin", color="C5D0C9"),
    bottom=Side(style="thin", color="C5D0C9"),
)
WRAP = Alignment(wrap_text=True, vertical="top")
LEFT = Alignment(wrap_text=True, vertical="center", horizontal="left")
CENTER = Alignment(wrap_text=True, vertical="center", horizontal="center")


def style_header_row(ws, row, start_col, end_col):
    for col in range(start_col, end_col + 1):
        cell = ws.cell(row, col)
        cell.font = WHITE
        cell.fill = HEADER_FILL
        cell.alignment = CENTER
        cell.border = THIN


def apply_body(ws, start_row, end_row, start_col, end_col, input_cols=None, yellow_rows=None):
    input_cols = input_cols or set()
    yellow_rows = yellow_rows or set()
    for r in range(start_row, end_row + 1):
        for c in range(start_col, end_col + 1):
            cell = ws.cell(r, c)
            cell.border = THIN
            cell.alignment = WRAP
            if c in input_cols or r in yellow_rows:
                cell.font = INPUT_FONT
                cell.fill = YELLOW
            else:
                cell.font = BODY
                if (r - start_row) % 2 == 1:
                    cell.fill = ALT


def set_widths(ws, widths):
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w


def add_title(ws, text, merge="A1:H1"):
    ws.merge_cells(merge)
    ws["A1"] = text
    ws["A1"].font = TITLE
    ws["A1"].fill = HEADER_FILL
    ws["A1"].alignment = Alignment(vertical="center", horizontal="left")
    ws.row_dimensions[1].height = 28


def add_note(ws, cell, text):
    ws[cell] = text
    ws[cell].font = MUTED
    ws[cell].alignment = WRAP


wb = Workbook()

# ---------------------------------------------------------------------------
# 1) Cover
# ---------------------------------------------------------------------------
cover = wb.active
cover.title = "01_Cover"
add_title(cover, "Client data & application migration plan", "A1:F1")
cover.merge_cells("A2:F2")
cover["A2"] = (
    "Move the existing dashboard from Google Cloud (images on the web server disk) "
    "to the client-owned server (images in SeaweedFS bucket). MongoDB records stay, file paths change."
)
cover["A2"].font = Font(name=ARIAL, size=11, color="0F1720")
cover["A2"].alignment = WRAP
cover.row_dimensions[2].height = 42

cover["A4"] = "How to use this file"
cover["A4"].font = H2
cover.merge_cells("A5:F5")
cover["A5"] = (
    "Yellow cells with blue text are for the client / team to fill (counts, paths, dates, owners). "
    "Do not overwrite green-text cells — they pull values from other sheets. "
    "CSV copies of every table are in the same folder for email / Google Sheets."
)
cover["A5"].font = MUTED
cover["A5"].alignment = WRAP
cover.row_dimensions[5].height = 40

headers = ["Item", "Value (fill yellow)", "Notes"]
for i, h in enumerate(headers, 1):
    cover.cell(7, i, h)
style_header_row(cover, 7, 1, 3)

cover_rows = [
    ("Project name", "Dashboard migration — Google Cloud to own server", "Change if the client uses another name"),
    ("Client", "", "Official client / company name"),
    ("Prepared by", "", "Your name / company"),
    ("Prepared date", "2026-12-02", "Presentation date"),
    ("Target go-live date", "", "DNS cutover date — pick a low-traffic window"),
    ("Google Cloud VM name / IP", "", "Old production server"),
    ("Old public domain", "", "e.g. app.client.com currently pointing to Google"),
    ("New public server", "10.10.30.100 (ports 80 and 443 only)", "Dashboard VM given by DevOps"),
    ("New object storage", "SeaweedFS S3 at 10.10.30.101:8333 (internal only)", "Not public; app talks to it internally"),
    ("New bucket name", "mubeen-images", "Confirm exact bucket name before copy"),
    ("New S3 folder prefix", "mubeen-test", "Change to production prefix e.g. uploads/ if agreed"),
    ("Old image folder on Google VM", "", "e.g. /var/www/app/uploads or nginx root path"),
    ("Old MongoDB database name", "", "Name used by the Next.js app"),
    ("Old Mongo collection for images/files", "", "Collection that stores image path / filename"),
    ("Field that stores file path today", "", "e.g. image, imageUrl, path, filename"),
    ("Estimated image count", "", "Fill after inventory — also on sheet 03"),
    ("Estimated image size (GB)", "", "Fill after inventory — also on sheet 03"),
    ("Acceptable downtime", "1–2 hours (recommended night/weekend)", "Can be near-zero with freeze + delta copy"),
    ("Rollback window", "7 days keep Google VM running read-only", "Do not destroy Google until sign-off"),
]
for i, (a, b, c) in enumerate(cover_rows, 8):
    cover.cell(i, 1, a).font = BODY_B
    cover.cell(i, 2, b).font = INPUT_FONT
    cover.cell(i, 2).fill = YELLOW
    cover.cell(i, 3, c).font = BODY
    for col in range(1, 4):
        cover.cell(i, col).border = THIN
        cover.cell(i, col).alignment = WRAP
    cover.row_dimensions[i].height = 22

cover["A28"] = "Decision we are asking the client to approve"
cover["A28"].font = H2
cover.merge_cells("A29:F32")
cover["A29"] = (
    "1) Keep Google Cloud live until the new server is proven.\n"
    "2) Copy all MongoDB data and all disk images; do not delete anything on Google during copy.\n"
    "3) Store images on SeaweedFS (private bucket). The public website never talks to the bucket VM.\n"
    "4) After a successful test, point the domain to the new server (80/443).\n"
    "5) Keep Google as backup for 7 days, then decommission."
)
cover["A29"].font = BODY
cover["A29"].alignment = WRAP
cover["A29"].fill = PANEL

set_widths(cover, [38, 55, 55, 18, 18, 18])
cover.freeze_panes = "A8"
cover.print_title_rows = "1:1"
cover.page_setup.orientation = "landscape"
cover.page_setup.fitToPage = True
cover.page_setup.fitToWidth = 1
cover.page_setup.fitToHeight = 0
cover.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 2) Current vs new
# ---------------------------------------------------------------------------
cmp = wb.create_sheet("02_Current_vs_New")
add_title(cmp, "Current system vs new system", "A1:E1")
cmp.merge_cells("A2:E2")
cmp["A2"] = "Same product for users. Storage of images is the main change. Public ports stay 80 and 443 only."
cmp["A2"].font = MUTED

for i, h in enumerate(["Layer", "Today (Google Cloud)", "After move (own server)", "What we copy", "What we change"], 1):
    cmp.cell(4, i, h)
style_header_row(cmp, 4, 1, 5)

cmp_rows = [
    (
        "Public access",
        "Users open the domain → Google VM",
        "Users open the same domain → new VM 10.10.30.100 on ports 80 and 443 only",
        "DNS record (cutover at the end)",
        "A/AAAA (or load balancer) points to new IP",
    ),
    (
        "Frontend",
        "React (with Next.js on Google)",
        "React dashboard on the new VM (nginx)",
        "Screens, branding, user flows — rebuild/port UI as agreed",
        "Hosted behind nginx on 80/443; no extra public ports",
    ),
    (
        "Backend",
        "Next.js / API on Google",
        "NestJS API on the new VM (Docker, internal)",
        "Business rules, APIs, auth if any",
        "Upload API writes to SeaweedFS instead of local disk",
    ),
    (
        "Database",
        "MongoDB on Google (documents + file paths)",
        "MongoDB in Docker on the new VM (not public)",
        "Full mongodump of all collections",
        "Image path fields updated from disk path to bucket key / API URL",
    ),
    (
        "Images / files",
        "Saved on nginx / backend folder on the Google disk",
        "Saved in SeaweedFS S3 bucket (internal VM 10.10.30.101:8333)",
        "Every file under the upload folder (rsync / tar)",
        "Files uploaded to bucket; dashboard loads them via the API (bucket stays private)",
    ),
    (
        "Secrets / config",
        "Env on Google (.env, nginx, PM2, etc.)",
        ".env on new VM: S3 endpoint, bucket, keys, region, prefix, Mongo URI",
        "List of env keys (not the secrets in this sheet)",
        "New S3 keys from DevOps; Mongo URI becomes mongodb://mongo:27017/...",
    ),
    (
        "Security",
        "Google firewall / whatever is in place today",
        "Only 80 and 443 public. Mongo 27017 and S3 8333 stay internal",
        "TLS certificate (Let’s Encrypt or client cert)",
        "Self-signed 443 can be replaced with a real certificate before go-live",
    ),
]
for i, row in enumerate(cmp_rows, 5):
    for c, val in enumerate(row, 1):
        cmp.cell(i, c, val)
        cmp.cell(i, c).font = BODY
        cmp.cell(i, c).alignment = WRAP
        cmp.cell(i, c).border = THIN
        if i % 2 == 0:
            cmp.cell(i, c).fill = ALT
    cmp.row_dimensions[i].height = 52

set_widths(cmp, [18, 38, 48, 36, 42])
cmp.freeze_panes = "A5"
cmp.page_setup.orientation = "landscape"
cmp.page_setup.fitToPage = True
cmp.page_setup.fitToWidth = 1
cmp.page_setup.fitToHeight = 0
cmp.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 3) Inventory (fill-in + formulas)
# ---------------------------------------------------------------------------
inv = wb.create_sheet("03_Inventory")
add_title(inv, "Data inventory (measure on Google Cloud first)", "A1:G1")
inv.merge_cells("A2:G2")
inv["A2"] = (
    "Fill yellow cells after a login on the old Google VM. Example row 8 shows the format. "
    "Totals at the bottom are formulas — do not type over them."
)
inv["A2"].font = MUTED

inv["A4"] = "A. Image folders on Google disk"
inv["A4"].font = H2
for i, h in enumerate(
    [
        "Folder path on Google VM",
        "File count",
        "Size (GB)",
        "Oldest file date",
        "Newest file date",
        "Who measured",
        "Notes",
    ],
    1,
):
    inv.cell(6, i, h)
style_header_row(inv, 6, 1, 7)

# example
example = [
    "/var/www/app/uploads (EXAMPLE — replace)",
    12500,
    48.5,
    "2022-03-01",
    "2026-12-01",
    "DevOps",
    "Delete this example after real numbers",
]
for c, v in enumerate(example, 1):
    inv.cell(8, c, v)
    inv.cell(8, c).font = MUTED
    inv.cell(8, c).fill = PANEL
    inv.cell(8, c).border = THIN
    inv.cell(8, c).alignment = WRAP

# blank fill rows 9-13
for r in range(9, 14):
    for c in range(1, 8):
        inv.cell(r, c, None)
        inv.cell(r, c).font = INPUT_FONT
        inv.cell(r, c).fill = YELLOW
        inv.cell(r, c).border = THIN
    inv.cell(r, 2).number_format = "#,##0"
    inv.cell(r, 3).number_format = "0.00"

inv["A14"] = "TOTAL (real rows 9–13 only; example row 8 excluded)"
inv["A14"].font = BODY_B
inv["B14"] = "=SUM(B9:B13)"
inv["C14"] = "=SUM(C9:C13)"
inv["B14"].font = Font(name=ARIAL, size=10, bold=True)
inv["C14"].font = Font(name=ARIAL, size=10, bold=True)
inv["B14"].number_format = "#,##0"
inv["C14"].number_format = '0.00" GB"'
for c in range(1, 8):
    inv.cell(14, c).fill = PHASE_FILL
    inv.cell(14, c).border = THIN
    inv.cell(14, c).font = WHITE if c != 1 else Font(name=ARIAL, size=10, bold=True, color="FFFFFF")
inv["A14"].font = WHITE

inv["A16"] = "B. MongoDB on Google"
inv["A16"].font = H2
for i, h in enumerate(
    ["Database", "Collection (table)", "Document count", "Size (MB)", "Has image path field?", "Field name", "Notes"],
    1,
):
    inv.cell(17, i, h)
style_header_row(inv, 17, 1, 7)

mongo_example = ["appdb (EXAMPLE)", "users", 3200, 25, "Yes", "avatar", "Example — replace"]
for c, v in enumerate(mongo_example, 1):
    inv.cell(18, c, v)
    inv.cell(18, c).font = MUTED
    inv.cell(18, c).fill = PANEL
    inv.cell(18, c).border = THIN

for r in range(19, 26):
    for c in range(1, 8):
        inv.cell(r, c, None)
        inv.cell(r, c).font = INPUT_FONT
        inv.cell(r, c).fill = YELLOW
        inv.cell(r, c).border = THIN
    inv.cell(r, 3).number_format = "#,##0"
    inv.cell(r, 4).number_format = "0.0"

inv["A26"] = "TOTAL documents (rows 19–25)"
inv["A26"].font = WHITE
inv["C26"] = "=SUM(C19:C25)"
inv["D26"] = "=SUM(D19:D25)"
inv["C26"].number_format = "#,##0"
inv["D26"].number_format = '0.0" MB"'
for c in range(1, 8):
    inv.cell(26, c).fill = PHASE_FILL
    inv.cell(26, c).border = THIN
    inv.cell(26, c).font = WHITE

inv["A28"] = "C. Commands to run on the Google VM (for the inventory)"
inv["A28"].font = H2
cmds = [
    "Find upload folders:  sudo du -sh /var/www /home /opt 2>/dev/null | sort -h",
    "Count files:          find /PATH/TO/UPLOADS -type f | wc -l",
    "Size:                 du -sh /PATH/TO/UPLOADS",
    "Mongo collections:    mongosh DBNAME --eval 'db.getCollectionNames()'",
    "Count one collection: mongosh DBNAME --eval 'db.COLLECTION.countDocuments()'",
    "Dump size later:      mongodump --out /tmp/mongo-backup",
]
for i, line in enumerate(cmds, 29):
    inv.merge_cells(start_row=i, start_column=1, end_row=i, end_column=7)
    inv.cell(i, 1, line).font = Font(name="Consolas", size=9)

set_widths(inv, [48, 22, 18, 18, 22, 22, 36])
inv.freeze_panes = "A7"
inv.page_setup.orientation = "landscape"
inv.page_setup.fitToPage = True
inv.page_setup.fitToWidth = 1
inv.page_setup.fitToHeight = 0
inv.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 4) Phases
# ---------------------------------------------------------------------------
ph = wb.create_sheet("04_Phases")
add_title(ph, "Migration phases (recommended order — do not skip)", "A1:H1")
ph.merge_cells("A2:H2")
ph["A2"] = (
    "Yellow Owner and Planned dates are inputs. Duration (days) is an estimate you can edit. "
    "End date is a formula: start + duration. Total days at the bottom is a formula."
)
ph["A2"].font = MUTED

for i, h in enumerate(
    [
        "Phase",
        "What happens",
        "Owner (fill)",
        "Duration days (fill)",
        "Start date (fill)",
        "End date (formula)",
        "Google still live?",
        "Client sees downtime?",
    ],
    1,
):
    ph.cell(4, i, h)
style_header_row(ph, 4, 1, 8)

phases = [
    (
        "0. Approve plan",
        "Client signs off architecture, downtime window, and that Google stays as backup for 7 days after cutover.",
        "",
        1,
        None,
        "Yes",
        "No",
    ),
    (
        "1. Inventory",
        "On Google VM: measure image folders, Mongo collections, counts, sizes. Fill sheet 03.",
        "",
        1,
        None,
        "Yes",
        "No",
    ),
    (
        "2. New stack ready",
        "Own server already has NestJS + React + Mongo + SeaweedFS access (tested with one image).",
        "",
        1,
        None,
        "Yes",
        "No",
    ),
    (
        "3. Copy MongoDB",
        "mongodump on Google → copy dump to new VM → mongorestore into Docker Mongo. Do not drop Google data.",
        "",
        1,
        None,
        "Yes",
        "No",
    ),
    (
        "4. Copy image files",
        "rsync or tar the upload folder from Google to a staging disk on the new VM (or a jump box).",
        "",
        2,
        None,
        "Yes",
        "No",
    ),
    (
        "5. Load images into bucket",
        "aws s3 sync staging folder → s3://bucket/prefix/ using internal endpoint 10.10.30.101:8333.",
        "",
        2,
        None,
        "Yes",
        "No",
    ),
    (
        "6. Map old paths to new keys",
        "Script: for each Mongo document, replace disk path with s3Key + public URL /api/images/:id/file (or keep filename and rewrite).",
        "",
        2,
        None,
        "Yes",
        "No",
    ),
    (
        "7. Staging test",
        "Open new dashboard on IP/hosts file. Spot-check users, records, random images. Compare counts vs inventory.",
        "",
        2,
        None,
        "Yes",
        "No",
    ),
    (
        "8. Freeze + delta",
        "Put Google app in read-only (or short freeze). Copy only files/docs created since step 3–5. Repeat restore/sync.",
        "",
        1,
        None,
        "Read-only",
        "Optional short freeze",
    ),
    (
        "9. DNS cutover",
        "Point domain to 10.10.30.100. Confirm 80/443. Watch logs. Keep Google VM running but not receiving public traffic.",
        "",
        1,
        None,
        "Standby",
        "Minutes of DNS (can be near-zero with low TTL)",
    ),
    (
        "10. Warranty / decommission",
        "7 days monitoring. Then snapshot Google and shut it down only after written client sign-off.",
        "",
        7,
        None,
        "Backup only",
        "No",
    ),
]

for i, row in enumerate(phases, 5):
    r = i
    ph.cell(r, 1, row[0]).font = BODY_B
    ph.cell(r, 2, row[1]).font = BODY
    ph.cell(r, 3, row[2]).font = INPUT_FONT
    ph.cell(r, 3).fill = YELLOW
    ph.cell(r, 4, row[3]).font = INPUT_FONT
    ph.cell(r, 4).fill = YELLOW
    ph.cell(r, 4).number_format = "0"
    ph.cell(r, 5).font = INPUT_FONT
    ph.cell(r, 5).fill = YELLOW
    ph.cell(r, 5).number_format = "YYYY-MM-DD"
    # End = start + duration (duration is days; Excel date + n)
    ph.cell(r, 6, f'=IF(E{r}="","",E{r}+D{r})')
    ph.cell(r, 6).font = LINK_FONT
    ph.cell(r, 6).number_format = "YYYY-MM-DD"
    ph.cell(r, 7, row[5]).font = BODY
    ph.cell(r, 8, row[6]).font = BODY
    for c in range(1, 9):
        ph.cell(r, c).border = THIN
        ph.cell(r, c).alignment = WRAP
        if c not in (3, 4, 5) and i % 2 == 0:
            if ph.cell(r, c).fill.fgColor is None or c in (1, 2, 7, 8):
                pass
        if c in (1, 2, 7, 8) and (i % 2 == 0):
            ph.cell(r, c).fill = ALT
    ph.row_dimensions[r].height = 48

ph["A16"] = "Total estimated days (sum of duration column)"
ph["A16"].font = WHITE
ph.merge_cells("A16:C16")
ph["D16"] = "=SUM(D5:D15)"
ph["D16"].font = Font(name=ARIAL, size=12, bold=True, color="FFFFFF")
ph["D16"].number_format = '0" days"'
for c in range(1, 9):
    ph.cell(16, c).fill = HEADER_FILL
    ph.cell(16, c).border = THIN

ph["A18"] = "Chart data (for bar chart — duration by phase)"
ph["A18"].font = H3
ph["A19"] = "Phase"
ph["B19"] = "Days"
ph["A19"].font = WHITE
ph["B19"].font = WHITE
ph["A19"].fill = HEADER_FILL
ph["B19"].fill = HEADER_FILL
for i in range(5, 16):
    ph.cell(20 + i - 5, 1, f"=A{i}")
    ph.cell(20 + i - 5, 1).font = LINK_FONT
    ph.cell(20 + i - 5, 2, f"=D{i}")
    ph.cell(20 + i - 5, 2).font = LINK_FONT
    ph.cell(20 + i - 5, 2).number_format = "0"

chart = BarChart()
chart.type = "bar"
chart.grouping = "clustered"
chart.title = "Estimated days per phase"
chart.y_axis.title = "Phase"
chart.x_axis.title = "Days"
chart.legend = None
chart.roundedCorners = False
if chart.title:
    chart.title.overlay = False
chart.x_axis.delete = False
chart.y_axis.delete = False
chart.x_axis.title.overlay = False
chart.y_axis.title.overlay = False
data = Reference(ph, min_col=2, min_row=19, max_row=30)
cats = Reference(ph, min_col=1, min_row=20, max_row=30)
chart.add_data(data, titles_from_data=True)
chart.set_categories(cats)
chart.shape = 4
chart.style = 10
chart.width = 18
chart.height = 10
ph.add_chart(chart, "D18")

set_widths(ph, [28, 52, 18, 18, 18, 18, 16, 28])
ph.freeze_panes = "A5"
ph.page_setup.orientation = "landscape"
ph.page_setup.fitToPage = True
ph.page_setup.fitToWidth = 1
ph.page_setup.fitToHeight = 0
ph.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 5) How images move
# ---------------------------------------------------------------------------
img = wb.create_sheet("05_How_Images_Move")
add_title(img, "How image files move (disk → SeaweedFS bucket)", "A1:F1")
img.merge_cells("A2:F2")
img["A2"] = (
    "Users will not upload to Google during the freeze. Bucket VM is not public. "
    "The new API reads/writes S3 internally, then serves files on 80/443."
)
img["A2"].font = MUTED

for i, h in enumerate(["Step", "Where", "Action", "Example command / tool", "Success check", "If it fails"], 1):
    img.cell(4, i, h)
style_header_row(img, 4, 1, 6)

img_rows = [
    (
        "1",
        "Google VM",
        "Confirm the real upload directory (nginx root, Next.js public/, or a custom uploads folder).",
        "find / -iname '*upload*' 2>/dev/null | head",
        "Folder exists and file count matches inventory",
        "Ask the old developer for the path in next.config / multer dest",
    ),
    (
        "2",
        "Google VM",
        "Make a read-only copy (tar or rsync) so live app is not disturbed.",
        "sudo tar -czf /tmp/uploads.tgz -C /PATH uploads",
        "tar size ≈ du -sh of folder",
        "Retry; do not delete originals",
    ),
    (
        "3",
        "Google → new VM",
        "Copy archive over SSH (internal/VPN if required). Google may still be public; new bucket VM is not.",
        "scp uploads.tgz ubuntu@10.10.30.100:/tmp/",
        "md5/sha256 of file matches on both sides",
        "Resume with rsync -avP",
    ),
    (
        "4",
        "New dashboard VM",
        "Unpack to a staging folder, not into the app container.",
        "mkdir -p /data/migrate/uploads && tar -xzf /tmp/uploads.tgz -C /data/migrate/",
        "find /data/migrate/uploads | wc -l matches Google count",
        "Re-copy; do not sync an incomplete tree into the bucket",
    ),
    (
        "5",
        "New VM → SeaweedFS",
        "Upload tree into the bucket prefix. Path-style S3, custom endpoint.",
        'aws --endpoint-url http://10.10.30.101:8333 s3 sync /data/migrate/uploads s3://BUCKET/migrated/',
        "aws s3 ls and object count; spot-download 10 random files",
        "Check keys, endpoint, disk full on SeaweedFS VM — ask DevOps",
    ),
    (
        "6",
        "New API + Mongo",
        "Each old file becomes a Mongo document (or existing doc is updated) with s3Key, contentType, size.",
        "One-off migration script (not in production UI)",
        "Mongo count ≈ file count; dashboard thumbnails load",
        "Keep mapping CSV of old path → new key for retries",
    ),
    (
        "7",
        "User browser",
        "Dashboard requests /api/images/:id/file. NestJS streams from SeaweedFS. Bucket never exposed on 80/443.",
        "Open public URL after DNS",
        "Images visible, no 403/404 on sample IDs",
        "Rollback DNS to Google; files are still on Google disk",
    ),
]
for i, row in enumerate(img_rows, 5):
    for c, v in enumerate(row, 1):
        img.cell(i, c, v).font = BODY
        img.cell(i, c).alignment = WRAP
        img.cell(i, c).border = THIN
        if i % 2 == 0:
            img.cell(i, c).fill = ALT
    img.row_dimensions[i].height = 56

img["A13"] = "Important rule for the client"
img["A13"].font = H2
img.merge_cells("A14:F16")
img["A14"] = (
    "Do not copy images by downloading them through the old website one-by-one. That is slow and loses original files. "
    "Copy the folder on the server. Do not make the SeaweedFS VM public. "
    "After go-live, new uploads go only to the bucket; Google disk is backup until sign-off."
)
img["A14"].font = BODY
img["A14"].alignment = WRAP
img["A14"].fill = PANEL

set_widths(img, [8, 22, 42, 52, 36, 36])
img.freeze_panes = "A5"
img.page_setup.orientation = "landscape"
img.page_setup.fitToPage = True
img.page_setup.fitToWidth = 1
img.page_setup.fitToHeight = 0
img.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 6) How Mongo moves
# ---------------------------------------------------------------------------
mon = wb.create_sheet("06_How_Mongo_Moves")
add_title(mon, "How MongoDB data moves (Google → Docker Mongo on own server)", "A1:F1")
mon.merge_cells("A2:F2")
mon["A2"] = "Collections are the 'tables'. Documents are the rows. We copy everything, then rewrite only image path fields."
mon["A2"].font = MUTED

for i, h in enumerate(["Step", "Action", "Command (typical)", "Success check", "Risk", "Rollback"], 1):
    mon.cell(4, i, h)
style_header_row(mon, 4, 1, 6)

mon_rows = [
    (
        "1",
        "On Google: dump all databases used by the app (include users if stored in Mongo).",
        "mongodump --uri='mongodb://...' --out /tmp/mongo-dump",
        "Dump folder size > 0; metadata.json present per collection",
        "Wrong DB name → empty dump",
        "Google Mongo untouched",
    ),
    (
        "2",
        "Copy dump to new VM over SSH.",
        "scp -r /tmp/mongo-dump ubuntu@NEW:/tmp/mongo-dump",
        "Checksum match",
        "Incomplete copy",
        "Re-copy",
    ),
    (
        "3",
        "Restore into Docker Mongo (container testdashboard-mongo-1 or compose service mongo).",
        "docker exec -i testdashboard-mongo-1 mongorestore --drop -d seaweed /dump",
        "show collections; counts match Google",
        "--drop wipes target DB only, never Google",
        "Restore again from dump",
    ),
    (
        "4",
        "Keep a mapping of old image path → new s3 key (CSV log).",
        "Migration script writes migration_map.csv",
        "Row count = files processed",
        "Path mismatch (Next.js /public vs /uploads)",
        "Re-run script; Mongo still has original path until you update",
    ),
    (
        "5",
        "Update documents: set s3Key, s3Bucket, url; keep oldPath for safety.",
        "db.imagerecords.updateMany / custom script",
        "Sample 20 IDs: oldPath present, s3Key present, file opens",
        "Wrong prefix in bucket",
        "Revert field from oldPath",
    ),
    (
        "6",
        "Do not migrate Mongo system collections unless needed. Recreate app indexes on new Mongo.",
        "db.collection.getIndexes() on Google; createIndexes on new",
        "Query times acceptable on dashboard list",
        "Missing unique index → duplicate users",
        "Rebuild indexes",
    ),
    (
        "7",
        "After freeze: dump only the delta (or full dump again if small) and restore once more before DNS.",
        "Repeat 1–3 with a timestamp filter if collections are huge",
        "New records since first dump exist on new Mongo",
        "Writes during copy get lost without freeze",
        "Delay cutover and repeat delta",
    ),
]
for i, row in enumerate(mon_rows, 5):
    for c, v in enumerate(row, 1):
        mon.cell(i, c, v).font = BODY
        mon.cell(i, c).alignment = WRAP
        mon.cell(i, c).border = THIN
        if i % 2 == 0:
            mon.cell(i, c).fill = ALT
    mon.row_dimensions[i].height = 52

mon["A13"] = "How to check after restore (on new server)"
mon["A13"].font = H2
mon.merge_cells("A14:F16")
mon["A14"] = (
    "docker exec -it testdashboard-mongo-1 mongosh seaweed\n"
    "show collections\n"
    "db.imagerecords.countDocuments()\n"
    "db.imagerecords.find().limit(3).pretty()\n"
    "Compare counts with Google: they must match after the final delta restore."
)
mon["A14"].font = Font(name="Consolas", size=9)
mon["A14"].alignment = WRAP
mon["A14"].fill = PANEL

set_widths(mon, [8, 42, 48, 36, 32, 28])
mon.freeze_panes = "A5"
mon.page_setup.orientation = "landscape"
mon.page_setup.fitToPage = True
mon.page_setup.fitToWidth = 1
mon.page_setup.fitToHeight = 0
mon.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 7) Path mapping
# ---------------------------------------------------------------------------
mp = wb.create_sheet("07_Path_Mapping")
add_title(mp, "What changes inside each Mongo document (image fields)", "A1:E1")
mp.merge_cells("A2:E2")
mp["A2"] = (
    "Fill the yellow 'Old field name' if it differs. New app fields are already defined. "
    "Keep oldPath so we can roll back without a second dump."
)
mp["A2"].font = MUTED

for i, h in enumerate(["Purpose", "Typical old field (Google / Next.js)", "New field (own server)", "Example old value", "Example new value"], 1):
    mp.cell(4, i, h)
style_header_row(mp, 4, 1, 5)

maps = [
    ("Record id", "_id", "_id (unchanged)", "ObjectId(...)", "same"),
    ("Display name", "name / title", "name", "photo 12", "photo 12"),
    ("Extra text", "description / data", "data", "any notes", "any notes"),
    ("Original filename", "filename / originalname", "originalName", "cat.jpg", "cat.jpg"),
    (
        "Where the bytes live",
        "path / image / url (disk or /uploads/cat.jpg)",
        "s3Key",
        "/var/www/app/uploads/cat.jpg",
        "migrated/cat.jpg",
    ),
    ("Bucket", "(none — disk)", "s3Bucket", "", "mubeen-images"),
    ("Public way to view", "https://old-domain/uploads/cat.jpg", "url (API)", "/uploads/cat.jpg", "/api/images/<id>/file"),
    ("Safety copy of old path", "(same as path)", "oldPath (we add this)", "/uploads/cat.jpg", "/uploads/cat.jpg"),
    ("How it was created", "(none)", "source", "", "migrated | upload | base64"),
]
for i, row in enumerate(maps, 5):
    for c, v in enumerate(row, 1):
        cell = mp.cell(i, c, v)
        cell.font = INPUT_FONT if c == 2 else BODY
        if c == 2:
            cell.fill = YELLOW
        elif i % 2 == 0:
            cell.fill = ALT
        cell.alignment = WRAP
        cell.border = THIN
    mp.row_dimensions[i].height = 36

mp["A15"] = "Client-friendly summary"
mp["A15"].font = H2
mp.merge_cells("A16:E18")
mp["A16"] = (
    "User names, emails, orders, and all other Mongo data stay as they are. "
    "Only the pointer to the picture changes: from a folder on the Google disk to an object in the SeaweedFS bucket. "
    "The website still shows the picture; the user does not need a new account."
)
mp["A16"].font = BODY
mp["A16"].alignment = WRAP
mp["A16"].fill = PANEL

set_widths(mp, [28, 42, 32, 36, 36])
mp.freeze_panes = "A5"
mp.page_setup.orientation = "landscape"
mp.page_setup.fitToPage = True
mp.page_setup.fitToWidth = 1
mp.page_setup.fitToHeight = 0
mp.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 8) Cutover checklist
# ---------------------------------------------------------------------------
ck = wb.create_sheet("08_Cutover_Checklist")
add_title(ck, "Go-live checklist (print this for cutover night)", "A1:E1")
ck.merge_cells("A2:E2")
ck["A2"] = "Status column: type Not started / In progress / Done / Blocked. Yellow Owner and Actual time are inputs."
ck["A2"].font = MUTED

for i, h in enumerate(["#", "Check", "Owner (fill)", "Status (fill)", "Actual time (fill)"], 1):
    ck.cell(4, i, h)
style_header_row(ck, 4, 1, 5)

checks = [
    "Inventory sheet 03 completed (counts and GB filled, not only the example row)",
    "New VM: docker compose healthy; /api/health returns ok",
    "SeaweedFS: aws s3 ls works from new VM; test upload visible",
    "TLS: real certificate on 443 or client accepts HTTP 80 for first cutover",
    "Mongo restore counts match Google",
    "Image object counts in bucket match (or documented exceptions)",
    "20 random old records: image opens on new dashboard",
    "New upload button: file lands in bucket and in Mongo",
    "Postman base64 API works",
    "Login / roles work if the old app had auth (port those users)",
    "DNS TTL lowered 24h before cutover (e.g. 300 seconds)",
    "Google app set read-only or freeze window announced to users",
    "Final delta copy of files + Mongo completed",
    "DNS A record → 10.10.30.100",
    "Browse production domain: images + forms",
    "Monitor 24h (5xx, disk, Mongo, S3 errors)",
    "Client written sign-off",
    "Google VM remains 7 days then snapshot + stop",
]
for i, text in enumerate(checks, 5):
    ck.cell(i, 1, i - 4).font = BODY
    ck.cell(i, 2, text).font = BODY
    ck.cell(i, 3, "").font = INPUT_FONT
    ck.cell(i, 3).fill = YELLOW
    ck.cell(i, 4, "Not started").font = INPUT_FONT
    ck.cell(i, 4).fill = YELLOW
    ck.cell(i, 5, "").font = INPUT_FONT
    ck.cell(i, 5).fill = YELLOW
    for c in range(1, 6):
        ck.cell(i, c).border = THIN
        ck.cell(i, c).alignment = WRAP
    ck.row_dimensions[i].height = 22

ck["A24"] = "Done count"
ck["B24"] = '=COUNTIF(D5:D22,"Done")'
ck["C24"] = "of"
ck["D24"] = "=COUNTA(D5:D22)"
ck["B24"].font = Font(name=ARIAL, size=12, bold=True, color="008000")
ck["D24"].font = Font(name=ARIAL, size=12, bold=True, color="008000")
ck["A24"].font = BODY_B
for c in range(1, 6):
    ck.cell(24, c).fill = PANEL
    ck.cell(24, c).border = THIN

# conditional formatting for Done
green = PatternFill("solid", fgColor="C6EFD4")
ck.conditional_formatting.add(
    "D5:D22",
    FormulaRule(formula=['$D5="Done"'], fill=green),
)
red = PatternFill("solid", fgColor="F8D0D0")
ck.conditional_formatting.add(
    "D5:D22",
    FormulaRule(formula=['$D5="Blocked"'], fill=red),
)

set_widths(ck, [6, 78, 18, 16, 20])
ck.freeze_panes = "A5"
ck.page_setup.orientation = "landscape"
ck.page_setup.fitToPage = True
ck.page_setup.fitToWidth = 1
ck.page_setup.fitToHeight = 0
ck.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 9) Risks
# ---------------------------------------------------------------------------
rk = wb.create_sheet("09_Risks")
add_title(rk, "Risks, impact, and what we do about them", "A1:F1")

for i, h in enumerate(["Risk", "Likelihood", "Impact", "What it looks like", "Mitigation", "Owner (fill)"], 1):
    rk.cell(4, i, h)
style_header_row(rk, 4, 1, 6)

risks = [
    (
        "Wrong upload folder copied",
        "Medium",
        "High",
        "Dashboard missing many pictures",
        "Inventory first; compare file counts; keep oldPath; Google stays up",
        "",
    ),
    (
        "Writes during copy are lost",
        "Medium",
        "High",
        "Users uploaded on Google after dump; new site missing those rows/files",
        "Freeze or read-only + delta copy before DNS",
        "",
    ),
    (
        "Mongo path field not the one we think",
        "High",
        "High",
        "Files in bucket but UI still 404",
        "Sheet 07 mapping reviewed with a sample of real documents before bulk update",
        "",
    ),
    (
        "SeaweedFS disk full / keys lack permission",
        "Low",
        "High",
        "s3 sync fails mid-way",
        "DevOps capacity check; test upload already succeeded; sync is restartable",
        "",
    ),
    (
        "Only 80/443 public — ops forgets bucket is internal",
        "Low",
        "Medium",
        "Someone tries to open 10.10.30.101 from internet",
        "Design: API proxy. Never publish 8333",
        "",
    ),
    (
        "DNS / TLS issues at cutover",
        "Medium",
        "Medium",
        "Browser warning or old IP cached",
        "Lower TTL 24h before; real cert ready; keep Google for rollback",
        "",
    ),
    (
        "Next.js features not yet in NestJS app",
        "Medium",
        "High",
        "Missing pages after cutover",
        "Feature gap list before go-live; migrate in waves if needed (images first, then remaining modules)",
        "",
    ),
    (
        "Deleting Google too early",
        "Low",
        "Critical",
        "No rollback",
        "7-day warranty; written sign-off; snapshot before stop",
        "",
    ),
]
for i, row in enumerate(risks, 5):
    for c, v in enumerate(row, 1):
        cell = rk.cell(i, c, v)
        cell.font = INPUT_FONT if c == 6 else BODY
        if c == 6:
            cell.fill = YELLOW
        elif row[2] == "Critical":
            cell.fill = RED_FILL
        elif i % 2 == 0:
            cell.fill = ALT
        cell.alignment = WRAP
        cell.border = THIN
    rk.row_dimensions[i].height = 48

set_widths(rk, [36, 14, 12, 42, 52, 16])
rk.freeze_panes = "A5"
rk.page_setup.orientation = "landscape"
rk.page_setup.fitToPage = True
rk.page_setup.fitToWidth = 1
rk.page_setup.fitToHeight = 0
rk.sheet_properties.pageSetUpPr.fitToPage = True

# ---------------------------------------------------------------------------
# 10) What we need from client
# ---------------------------------------------------------------------------
nd = wb.create_sheet("10_From_Client")
add_title(nd, "What we need from the client and from DevOps before copy starts", "A1:D1")

for i, h in enumerate(["#", "Request", "Who", "Status (fill)"], 1):
    nd.cell(4, i, h)
style_header_row(nd, 4, 1, 4)

needs = [
    ("SSH (or screen-share) to the Google VM with sudo to read upload folder and Mongo", "Client / old vendor"),
    ("Exact image folder path(s) if known", "Old vendor"),
    ("Mongo connection string or local mongodump permission", "Old vendor"),
    ("List of features that must work on day 1 vs can wait", "Client"),
    ("Go-live date and acceptable freeze window", "Client"),
    ("Who announces downtime to end users", "Client"),
    ("Domain DNS access to change A record", "Client / DevOps"),
    ("Real TLS certificate or approval to use HTTP 80 first", "DevOps / Client"),
    ("SeaweedFS access key, secret, bucket name, prefix for production", "DevOps"),
    ("Confirm SeaweedFS has enough disk for all Google images + growth", "DevOps"),
    ("Written approval: Google kept 7 days after cutover", "Client"),
]
for i, (req, who) in enumerate(needs, 5):
    nd.cell(i, 1, i - 4).font = BODY
    nd.cell(i, 2, req).font = BODY
    nd.cell(i, 3, who).font = BODY
    nd.cell(i, 4, "Not started").font = INPUT_FONT
    nd.cell(i, 4).fill = YELLOW
    for c in range(1, 5):
        nd.cell(i, c).border = THIN
        nd.cell(i, c).alignment = WRAP
    nd.row_dimensions[i].height = 22

nd["A17"] = "Open items still Not started"
nd["B17"] = '=COUNTIF(D5:D15,"Not started")'
nd["B17"].font = Font(name=ARIAL, size=12, bold=True, color="0000FF")
nd["A17"].font = BODY_B
nd["B17"].fill = YELLOW

set_widths(nd, [6, 78, 22, 16])
nd.freeze_panes = "A5"
nd.page_setup.orientation = "landscape"
nd.page_setup.fitToPage = True
nd.page_setup.fitToWidth = 1
nd.page_setup.fitToHeight = 0
nd.sheet_properties.pageSetUpPr.fitToPage = True

# print settings all sheets
for ws in wb.worksheets:
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_view.showGridLines = False
    ws.print_options.horizontalCentered = True
    ws.oddHeader.left.text = "Google Cloud → own server migration"
    ws.oddFooter.left.text = "&A"
    ws.oddFooter.right.text = "Page &P of &N"

wb.save(XLSX)

# CSV exports (values as written; formulas exported as formula text for transparency)
# Also a values-friendly CSV of phases without formulas for clients who only open CSV.


def sheet_to_csv(ws, path, max_row, max_col):
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        for r in range(1, max_row + 1):
            row = []
            for c in range(1, max_col + 1):
                v = ws.cell(r, c).value
                row.append("" if v is None else v)
            writer.writerow(row)


sheet_to_csv(cover, OUT / "01_Cover.csv", 32, 3)
sheet_to_csv(cmp, OUT / "02_Current_vs_New.csv", 11, 5)
sheet_to_csv(inv, OUT / "03_Inventory.csv", 35, 7)
sheet_to_csv(ph, OUT / "04_Phases.csv", 31, 8)
sheet_to_csv(img, OUT / "05_How_Images_Move.csv", 16, 6)
sheet_to_csv(mon, OUT / "06_How_Mongo_Moves.csv", 16, 6)
sheet_to_csv(mp, OUT / "07_Path_Mapping.csv", 18, 5)
sheet_to_csv(ck, OUT / "08_Cutover_Checklist.csv", 24, 5)
sheet_to_csv(rk, OUT / "09_Risks.csv", 12, 6)
sheet_to_csv(nd, OUT / "10_From_Client.csv", 17, 4)

print("Wrote", XLSX)
