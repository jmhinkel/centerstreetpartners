import { parseFilename, printedDate } from './sync-drive.mjs';

// [filename, category, expected date, expected issue, expected title]
const cases = [
  // the canonical form must still work
  ['2026-04-10 #22 Why Finance Is Just As Important.docx', 'Legacy Builders', '2026-04-10', 22, 'Why Finance Is Just As Important'],
  ['Wars and Rumors of Wars.docx', 'Gold Report', null, null, 'Wars and Rumors of Wars'],

  // Brad's actual naming: issue number first, THEN the category.
  ['49_Legacy Builders - Back to the Future.docx', 'Legacy Builders', null, 49, 'Back to the Future'],
  ['40_Legacy Builders Ron Paul Was Right!.docx', 'Legacy Builders', null, 40, 'Ron Paul Was Right!'],
  ['35_Legacy Builders The Fundamentals Driving Gold in 2026.docx', 'Legacy Builders', null, 35, 'The Fundamentals Driving Gold in 2026'],
  ['30_Legacy Builders When to Start Social Security.docx', 'Legacy Builders', null, 30, 'When to Start Social Security'],

  // what Brad's back catalogue probably looks like
  ['Legacy Builders 14.docx', 'Legacy Builders', null, 14, ''],
  ['Legacy Builders #14 - Honest Money.docx', 'Legacy Builders', null, 14, 'Honest Money'],
  ['LB #9 The Stewardship Mindset.docx', 'Legacy Builders', null, 9, 'The Stewardship Mindset'],
  ['Legacy Builders No. 7 Inflation Is A Tax.docx', 'Legacy Builders', null, 7, 'Inflation Is A Tax'],
  ['Issue 12 - Sound Money.docx', 'Legacy Builders', null, 12, 'Sound Money'],
  ['12 - Sound Money.docx', 'Legacy Builders', null, 12, 'Sound Money'],
  ['Legacy_Builders_18_Inflation.docx', 'Legacy Builders', null, 18, 'Inflation'],

  // dates in the spellings people actually type
  ['4-10-2026 Gold Outlook.docx', 'Gold Report', '2026-04-10', null, 'Gold Outlook'],
  ['04/10/26 Gold Outlook.docx', 'Gold Report', '2026-04-10', null, 'Gold Outlook'],
  ['2024-06 Mid Year Review.docx', 'Gold Report', '2024-06-01', null, 'Mid Year Review'],
  ['2026.03.18 Wars and Rumors.docx', 'Gold Report', '2026-03-18', null, 'Wars and Rumors'],

  // both, in either order
  ['#21 2026-04-03 Ancient Wisdom.docx', 'Legacy Builders', '2026-04-03', 21, 'Ancient Wisdom'],
  ['2026-04-03 #21 Ancient Wisdom.docx', 'Legacy Builders', '2026-04-03', 21, 'Ancient Wisdom'],

  // date at the end
  ['Straits of Hormuz 4.29.26.docx', "Jay's Articles", '2026-04-29', null, 'Straits of Hormuz'],
  ['Passing Down 6.18.26.docx', "Jay's Articles", '2026-06-18', null, 'Passing Down'],
  ['silver_ratios_agriculture 4.8.26.docx', "Jay's Articles", '2026-04-08', null, 'silver ratios agriculture'],
  ['Gold Outlook - 2026-04-10.docx', 'Gold Report', '2026-04-10', null, 'Gold Outlook'],
  ['Gold Outlook (4/10/2026).docx', 'Gold Report', '2026-04-10', null, 'Gold Outlook'],
  ['Silver Hits 4.26.docx', 'Gold Report', null, null, 'Silver Hits 4.26'],

  // traps: a year must not be mistaken for an issue number
  ['2026 Outlook.docx', 'Gold Report', null, null, '2026 Outlook'],
  ['1929 And What It Teaches.docx', 'Legacy Builders', null, null, '1929 And What It Teaches'],

  // a title that merely starts with the category word should not lose it
  ['Gold Reports Are Not Forecasts.docx', 'Gold Report', null, null, 'Gold Reports Are Not Forecasts'],

  // pdf and .doc extensions
  ['Legacy Builders #3 Early Days.pdf', 'Legacy Builders', null, 3, 'Early Days'],
  ['Meet Jay Hinkel!.doc', "Jay's Articles", null, null, 'Meet Jay Hinkel!'],
];

let pass = 0, fail = 0;
for (const [name, cat, eDate, eIssue, eTitle] of cases) {
  const got = parseFilename(name, cat);
  const ok = got.date === eDate && got.issue === eIssue && got.title === eTitle;
  if (ok) { pass += 1; }
  else {
    fail += 1;
    console.log(`FAIL  ${name}`);
    console.log(`      expected date=${eDate} issue=${eIssue} title=${JSON.stringify(eTitle)}`);
    console.log(`      got      date=${got.date} issue=${got.issue} title=${JSON.stringify(got.title)}`);
  }
}
// [document opening, expected date]
for (const [html, want] of [
  ['<p><strong>Legacy Builders</strong></p><p>August 14, 2026, #40</p>', '2026-08-14'],
  ['<h3>Silver Value of a Cow</h3><p>April 8, 2026</p>', '2026-04-08'],
  ['<p>Sept. 3, 2026</p>', '2026-09-03'],
  ['<p>On August 14, 2026, gold closed higher.</p>', null],
  ['<p>August 14, 2026 was a hard day for markets.</p>', null],
  ['<p>Date</p><p>No date here</p>', null],
]) {
  const got = printedDate(html);
  if (got === want) pass += 1;
  else { fail += 1; console.log(`FAIL  ${html}\n      expected ${want}, got ${got}`); }
}

console.log(`\n${pass} passed, ${fail} failed, ${pass + fail} total`);
process.exit(fail ? 1 : 0);
