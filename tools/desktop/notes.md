## The shortest way (read this before the first step)

**1. Make the file, then open it.** A sheet, a document, a text or slides live in a file. Write that file with code,
in your workspace or the shared folder, then show it: `desktop_open({app: "Numbers", file: "/…/squares.csv"})`. It
opens the file in the app and answers when its window is there. Never type data into an app by hand and never use its
Open dialog. This works on the computer Kriya itself runs on (Desktop control (Beta)).

- CSV for plain rows. XLSX when there are formulas, formats or several sheets **and** something already installed can
  write it (check first, e.g. `python3 -c "import openpyxl"`). Don't install anything for it; else CSV, and say so.
- Only documents open: csv, tsv, xlsx, ods, numbers, docx, odt, pages, rtf, pptx, odp, key, txt, md, pdf and pictures.

**2. A change: change the file again.** An open window usually keeps showing the old content, so:

1. Read the file as it is now. The user may have changed and saved it since: their changes go into yours.
2. Write the whole new version to a **new** file name beside it (`squares.new.csv`).
3. `desktop_open({file: "/…/squares.csv", new_version: "/…/squares.new.csv"})`. It takes the old file's place when nobody
   has that open or changed it; else it is saved beside it (`squares-2.csv`). The answer says which file to change
   next time.

- "Changed by someone else": read it again, merge, call again. Never write over it.
- An older window stays open and is out of date: say so. It may hold changes the user has not saved. Never save,
  close or change it without their yes. Changes they made in the app and did not save are not in the file: ask.
- Numbers and Pages make their own untitled document from a CSV, XLSX or DOCX: what the user changes there is not in
  your file. Ask them before you make a new version of something they worked on.

**3. Clicks and keys only where no file can do it** (a setting, a button, an app that keeps its data to itself).

- Steps you already know go in **one** call: `desktop_steps({steps: [{click: "[3]"}, {type: "Groceries", into: "[4]"},
  {key: "Tab"}, {key: "ctrl+s"}]})`. Never one call per key. It stops at the first surprise and says which steps were done.
- Cells of a sheet that has no file: select the first cell, then
  `desktop_type({table: [["n", "square"], [1, 1], [2, 4]]})`. Small tables only, and the app may correct quotes or capitals.
- The answer of each step shows what changed: no `desktop_read` after every step.
- Two or three tries that don't work: stop. Say what you saw, and offer the file you made or ask the user to do that step.
