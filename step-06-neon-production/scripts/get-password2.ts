const fs = require("fs");
const lines = fs.readFileSync(".dev.vars", "utf8").split("\n");
const urlLine = lines.find(l => l.includes("DATABASE_URL"));
const match = urlLine.match(/:([^@]+)@/);
if (match) {
  console.log(match[1]);
}
