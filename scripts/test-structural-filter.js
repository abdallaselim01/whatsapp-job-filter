// The structural filter reads every category-specific pattern from domain_terms.json (or the shipped example).
const path = require('path');
const { isStructurallyExcluded } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'structuralExclusionCheck.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
ok(isStructurallyExcluded('https://chat.whatsapp.com/abc123'), '1) a bare group invite is promotion');
ok(isStructurallyExcluded('ببحث عن عمل مناسب في اي مجال'), '2) a job seeker is not a job offer');
ok(!isStructurallyExcluded('مطلوب موظف للعمل من المنزل، التفاصيل في الرسالة'), '3) a plain job ad goes on to the AI');
process.exit(failed ? 1 : 0);
