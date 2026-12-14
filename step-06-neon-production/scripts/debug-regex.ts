const fs = require("fs");
const d = fs.readFileSync(".dev.vars","utf8");
const m = d.match(/MIGRATE_DATABASE_URL.*?['"]([^'"]+)['"]/);
if(m) console.log("Match:", m[1].substring(0, 80));