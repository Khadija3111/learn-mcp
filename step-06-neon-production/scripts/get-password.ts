const fs = require("fs");
const lines = fs.readFileSync(".dev.vars", "utf8").split("\n");
const m = lines.find(l => /DATABASE_URL/.test(l))?.match(/['"]([^'"]+)['"]/);
if (m) {
  console.log(m[1]);
}
