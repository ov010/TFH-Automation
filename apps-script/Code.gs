// Appends one bot log row to the LOGS tab.
//
// Columns: B = author, C = action, D = timestamp. Data starts at row 4.
// Everything else in the sheet is left alone.
//
// Deploy it once:
//   1. Open the sheet, then Extensions > Apps Script.
//   2. Replace the code with this file and save.
//   3. Deploy > New deployment > Select type "Web app".
//   4. Execute as: Me. Who has access: Anyone.
//   5. Deploy, copy the web app URL, and set it in the bot as LOG_WEBHOOK_URL.

const SHEET_NAME = "LOGS";
const FIRST_ROW = 4;

function doPost(e) {
  const body = JSON.parse(e.postData.contents);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);

  const last = sheet.getLastRow();
  const row = last < FIRST_ROW ? FIRST_ROW : last + 1;

  // Keep the timestamp as plain text, so Sheets does not reformat it.
  sheet.getRange(row, 4).setNumberFormat("@");

  sheet
    .getRange(row, 2, 1, 3)
    .setValues([[body.author || "", body.action || "", body.timestamp || ""]]);

  return ContentService.createTextOutput("ok");
}
