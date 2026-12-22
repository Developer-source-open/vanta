const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const DATA_DIR = "/srv/app/data";

app.get("/download", (req, res) => {
  const name = req.query.name;
  const filePath = path.join(DATA_DIR, name);
  const body = fs.readFileSync(filePath, "utf8");
  res.type("text/plain").send(body);
});

app.get("/hello", (req, res) => {
  const msg = req.query.msg || "";
  res.send(`<h1>Hello ${msg}</h1>`);
});

app.listen(3000);
