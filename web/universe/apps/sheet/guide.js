// What an AI worker reads once, with the answer to `open`. At most 1,600 characters (test/sheetdoc.test.ts).
export const guide = `Sheet: do({rev,label,commands}). One do = one undo step, all or nothing. Send 1-3 do calls, never one per cell. Cells: "B2", "A1:D9", "B:D", "Name!A1", "selection".
{"op":"set","at":"A1","rows":[["Item","Qty"],["Tea",4]]} typed as a person would; "=..." is a formula; "'007" stays text; null leaves a cell alone
{"op":"fill","at":"E2:E40","formula":"=SUM(B2:D2)"} written for the first cell, follows along like dragging it
{"op":"format","at":"A9:E9","bold":true,"fill":"#FFF1D6","num":"#,##0"} also italic, color, size, align, wrap, border:"all|outside|top|bottom|none"
{"op":"chart","kind":"column","title":"Sales","x":"A2:A8","y":["E1:E8"]} y: header + numbers, one series each, no total row; kind bar|line|area|pie|scatter; finds its own place, or "at":"G2","size":[480,280]; change with "id":"Chart 1"; {"op":"remove","id":"Chart 1"}
{"op":"insert","rows":"5:6"} or "cols":"C"; {"op":"delete","rows":"5"}; {"op":"clear","at":"A1:B2"}
{"op":"sort","at":"A1:E8","by":"E","desc":true,"header":true}; {"op":"filter","at":"A1:E8","col":"A","only":["Tea"]}
{"op":"width","cols":"A:C","px":120} (no px: fit); {"op":"freeze","rows":1}; {"op":"merge","at":"A1:D1"}; {"op":"unmerge","at":"A1"}
{"op":"rule","at":"B2:B9","kind":"scale|bars|top|above|below","value":10}; {"op":"choices","at":"C2:C9","list":["Yes","No"]}
{"op":"sheet.add","name":"Plan"}; {"op":"sheet.rename","sheet":"Plan","name":"New"}
look: "A1:D20", "A1:D20 formulas", "selection", "charts", "find:tea". Skip it if the summary is enough. "check" proves the result.`;
