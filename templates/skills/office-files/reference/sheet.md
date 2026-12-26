# New sheets

## With Sheets' commands (always there, nothing to fetch)

Write the commands to a file and run `node "$OFFICE" sheet commands.json "Budget.xlsx"`. The language is the Sheets
app's (`app_open` a sheet and read its guide for all of it):

```json
[{"op":"set","at":"A1","rows":[["Shop","Q3","Q4"],["North",120,140],["South",90,110]]},
 {"op":"fill","at":"D2:D3","formula":"=B2+C2"},
 {"op":"set","at":"D1","value":"Total"},
 {"op":"format","at":"A1:D1","bold":true,"fill":"#F2F2F2"}]
```

The results of the formulas are stored in the file, so every program shows them at once.

## With openpyxl and pandas (data work)

`node "$OFFICE" where` says how Python runs here. With uv: `uv run --with openpyxl==3.1.5 python make.py`
(add `--with pandas==2.3.3` only when you need pandas: it is a much bigger download the first time).

```python
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
wb = Workbook(); ws = wb.active; ws.title = 'Sales'
ws.append(['Shop', 'Q3', 'Q4', 'Total'])
for row in [['North', 120, 140], ['South', 90, 110]]:
    ws.append(row + [f'=B{ws.max_row + 1}+C{ws.max_row + 1}'])
ws['A1'].font = Font(bold=True)
wb.save('Budget.xlsx')
```

## Traps

- **openpyxl writes formulas without results.** Run `node "$OFFICE" recalc Budget.xlsx` before anyone else reads the
  file (a phone preview or a mail program shows empty cells otherwise). `check` warns when results are missing.
- **Never `load_workbook(data_only=True)` and then save**: every formula is replaced by its last value, for good.
- **openpyxl drops what it does not know** (shapes, pictures, slicers, some charts) when it saves a file it opened.
  For a file from someone else, change it in Sheets (`app_do`) or in its XML (`unpack` / `pack`); `check` lists what
  such a file has.
- Numbers as numbers, not text ("120", not "120 Rs"); one table per sheet with one header row; no merged cells in data.
