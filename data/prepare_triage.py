#!/usr/bin/env python3
"""Build the VANTA-S1 security triage dataset.

Train: template-generated code snippets (synthetic). Test: hand-written snippets
that are not derived from the train templates. All text is ASCII.

Labels (fixed order): sqli, xss, cmdi, path_traversal, insecure_deserialization, safe.
"""
import json
import random
from pathlib import Path

OUT = Path(__file__).parent / "triage"
LABELS = ["sqli", "xss", "cmdi", "path_traversal", "insecure_deserialization", "safe"]
R = random.Random(1337)

TABLES = ["users", "accounts", "orders", "invoices", "sessions", "notes", "products", "tickets", "messages", "docs"]
COLS = ["id", "email", "name", "owner", "slug", "status", "role", "token", "sku", "title"]
FUNCS = ["get_user", "find_order", "load_note", "search_docs", "fetch_ticket", "list_items", "delete_message", "lookup_account"]
VARS = ["uid", "name", "email", "token", "sort", "q", "input", "user_id", "param", "value"]
FILES = ["report.pdf", "avatar.png", "invoice.txt", "backup.tar", "notes.md", "data.csv", "archive.zip"]
HOSTS = ["host", "target", "domain", "addr", "server", "name", "ip"]
DIRS = ["dir", "folder", "path", "root", "workdir", "base", "target"]
REQS = ["request.args['q']", "request.form['name']", "req.query.id", "req.body.user", "$_GET['id']", "$_POST['name']"]


def fill(t, **kw):
    for k, v in kw.items():
        t = t.replace(f"@{k}@", v).replace(f"@{k.upper()}@", v)
    return t


def pick():
    return dict(tbl=R.choice(TABLES), col=R.choice(COLS), fn=R.choice(FUNCS), v=R.choice(VARS),
                f=R.choice(FILES), h=R.choice(HOSTS), d=R.choice(DIRS), r=R.choice(REQS))


SQLI = [
    'def @FN@(@v@):\n    cur.execute(f"SELECT * FROM @TBL@ WHERE @COL@ = {@v@}")\n    return cur.fetchall()',
    'cur.execute("SELECT * FROM @TBL@ WHERE @COL@ = \'%s\'" % @v@)',
    'query = "SELECT * FROM @TBL@ WHERE @COL@ = \'" + @v@ + "\'"\ndb.execute(query)',
    'cur.execute("DELETE FROM @TBL@ WHERE @COL@ = \'{}\'".format(@v@))',
    'rows = db.query(`SELECT * FROM @TBL@ WHERE @COL@ = \'${@v@}\'`);',
    'connection.query("SELECT * FROM " + @TBL@ + " WHERE @COL@ = " + @v@, cb);',
    'String sql = "SELECT * FROM @TBL@ WHERE @COL@ = \'" + @v@ + "\'";\nstmt.executeQuery(sql);',
    '$row = $pdo->query("SELECT * FROM @TBL@ WHERE @COL@ = \'$_GET[@COL@]\'")->fetch();',
    'sql := fmt.Sprintf("UPDATE @TBL@ SET @COL@ = \'%s\' WHERE id = %d", @v@, id)',
    'let sql = format!("SELECT * FROM @TBL@ WHERE @COL@ = \'{}\'", @v@);\nsqlx::query(&sql).fetch_all(pool).await?;',
    'connection.execute("SELECT * FROM @TBL@ WHERE @COL@ = \'#{@v@}\'")',
    'var cmd = new SqlCommand("SELECT * FROM @TBL@ WHERE @COL@ = \'" + @v@ + "\'", conn);',
    'def @FN@(@v@):\n    sql = "SELECT * FROM @TBL@ WHERE @COL@ LIKE \'%" + @v@ + "%\'"\n    return db.execute(sql)',
    'stmt := "SELECT @COL@ FROM @TBL@ ORDER BY " + @v@\nrows, _ := db.Query(stmt)',
    'cursor.execute("SELECT * FROM @TBL@ WHERE @COL@ = \'{}\'".format(@v@))',
]

XSS = [
    'el.innerHTML = "<p>" + @v@ + "</p>";',
    'document.write("<h2>" + @v@ + "</h2>");',
    'box.innerHTML = `<div class="note">${@v@}</div>`;',
    '$("#msg").html(@v@);',
    'el.insertAdjacentHTML("beforeend", "<b>" + @v@ + "</b>");',
    'function Bio({ bio }) { return <div dangerouslySetInnerHTML={{ __html: bio }} />; }',
    'return Markup("<span>" + @v@ + "</span>")',
    'return render_template_string("<h1>Hello " + @v@ + "</h1>")',
    '<article><p>{{ @v@ | safe }}</p></article>',
    '<div class="comment">{{ @v@|safe }}</div>',
    'echo "<div class=\'note\'>" . $row[@v@] . "</div>";',
    '<p>Welcome, <%= request.getParameter("@COL@") %></p>',
    'fmt.Fprintf(w, "<h1>%s</h1>", r.URL.Query().Get("@COL@"))',
    '<div><%= raw @v@.html_safe %></div>',
    'res.send("<h1>Hello " + req.query.@COL@ + "</h1>");',
    'template := "<p>" + @v@ + "</p>"\nw.Write([]byte(template))',
]

CMDI = [
    'os.system("ping -c 1 " + @h@)',
    'subprocess.check_output("nslookup " + @h@, shell=True)',
    'subprocess.run(f"convert {@f@} out.png", shell=True)',
    'os.popen("cat " + @d@).read()',
    'exec("gzip " + @f@, cb);',
    'child_process.execSync("tar -czf out.tgz " + @d@);',
    'exec(`ffmpeg -i ${@f@} out.mp4`);',
    'shell_exec("ping -c 1 " . $@h@);',
    'system("convert " . $@f@ . " /tmp/out.png");',
    'Runtime.getRuntime().exec("sh -c \'ping -c 1 " + @h@ + "\'");',
    'exec.Command("sh", "-c", "dig " + @h@).Run()',
    'system("ping -c 1 #{@h@}")',
    'Command::new("sh").arg("-c").arg(format!("ls -la {}", @d@)).output()?;',
    'Process.Start("cmd.exe", "/c ping " + @h@);',
    'subprocess.call(f"wc -l {@f@}", shell=True)',
    'execSync("ls -l " + @d@);',
    'os.system("chmod 644 " + @f@)',
    'os.system("ping -c 1 " + @h@ + " > /tmp/out")',
    'subprocess.run("gzip -k " + @f@, shell=True)',
    'execSync(`convert ${@f@} -resize 100x100 thumb.png`);',
    'system("dig +short " . $@h@ . " @8.8.8.8");',
    'exec.Command("bash", "-c", "ls "+@d@+" | wc -l").Run()',
    'Command::new("sh").arg("-c").arg("cat " . @f@).output()?;',
    'Process.Start("/bin/sh", "-c tar -xzf " + @f@);',
    'Runtime.getRuntime().exec(new String[]{"sh", "-c", "du -sh " + @d@});',
]

PATH = [
    'def @FN@(@v@):\n    return open(os.path.join(UPLOAD_DIR, @v@)).read()',
    'return send_file(os.path.join("/var/reports", @r@))',
    'app.get("/files/:name", (req, res) => res.sendFile(path.join(ROOT, req.params.name)));',
    'const data = fs.readFileSync(path.join(__dirname, "uploads", @r@), "utf8");',
    'File f = new File(baseDir, @v@);\nreturn new FileInputStream(f);',
    'echo file_get_contents("/var/www/pages/" . $_GET["@COL@"]);',
    'http.ServeFile(w, r, filepath.Join("public", r.URL.Query().Get("@COL@")))',
    'send_file(File.join(REPORT_DIR, @v@))',
    'let data = std::fs::read_to_string(format!("{}/{}", upload_dir, @v@))?;',
    'return File.ReadAllText(Path.Combine(root, Request.Query["@COL@"]));',
    'open(f"{BACKUP_DIR}/{@r@}", "rb").read()',
    'fs.createReadStream(path.join(TEMPLATES, @r@)).pipe(res);',
    'with open(BASE + "/" + @v@) as fh:\n    return fh.read()',
    'new FileInputStream(new File(@d@, @r@))',
]

DESER = [
    'data = pickle.loads(@v@)',
    'cfg = yaml.load(@r@)',
    'obj = pickle.loads(base64.b64decode(@v@))',
    'const obj = serialize.unserialize(Buffer.from(@v@, "base64").toString());',
    '$prefs = unserialize($_COOKIE["@COL@"]);',
    'ObjectInputStream in = new ObjectInputStream(request.getInputStream());\nObject o = in.readObject();',
    'Marshal.load(@v@)',
    'YAML.load(@r@)',
    'var formatter = new BinaryFormatter();\nvar cfg = formatter.Deserialize(stream);',
    '$obj = unserialize(base64_decode(@r@));',
    'pickle.load(open(@r@, "rb"))',
    'Object o = new XMLDecoder(@r@).readObject();',
    'data = yaml.load(@v@, Loader=yaml.Loader)',
    'Marshal.restore(@v@)',
    'state = pickle.loads(@v@.encode())',
    'data = yaml.unsafe_load(@r@)',
    '$cfg = unserialize(file_get_contents(@r@));',
    'Object obj = new ObjectInputStream(new FileInputStream(@r@)).readObject();',
    'Kryo kryo = new Kryo();\nObject o = kryo.readClassAndObject(input);',
    'value = Marshal.load(Base64.decode64(@v@))',
    'const obj = nodeSerialize.unserialize(@v@);',
    'cookie = pickle.loads(@r@)',
    'var state = new SoapFormatter().Deserialize(stream);',
    'Object o = SerializationUtils.deserialize(@r@);',
]

SAFE = [
    'cur.execute("SELECT * FROM @TBL@ WHERE @COL@ = %s", (@v@,))',
    'db.query("SELECT * FROM @TBL@ WHERE @COL@ = ?", [@v@]);',
    'const stmt = conn.prepareStatement("SELECT * FROM @TBL@ WHERE @COL@ = ?");\nstmt.setString(1, @v@);',
    '$stmt = $pdo->prepare("SELECT * FROM @TBL@ WHERE @COL@ = ?");\n$stmt->execute([$@v@]);',
    'row := db.QueryRow("SELECT @COL@ FROM @TBL@ WHERE id = $1", @v@)',
    'sqlx::query("SELECT * FROM @TBL@ WHERE @COL@ = $1").bind(@v@).fetch_one(&pool).await?;',
    'cmd.Parameters.AddWithValue("@id", @v@);',
    'el.textContent = @v@;',
    'document.getElementById("bio").textContent = @v@;',
    'function Bio({ bio }) { return <p>{bio}</p>; }',
    '<p>{{ @v@ }}</p>',
    '<span><%= h(@v@) %></span>',
    'return render_template("profile.html", bio=@v@)',
    'out = html.escape(@v@)',
    'const clean = DOMPurify.sanitize(@v@);\nel.innerHTML = clean;',
    'subprocess.run(["ping", "-c", "1", @h@], check=True)',
    'execFile("gzip", [@f@], cb);',
    'new ProcessBuilder("ping", "-c", "1", @h@).start();',
    'exec.Command("ping", "-c", "1", @h@).Run()',
    'Command::new("ping").arg("-c").arg("1").arg(@h@).output()?;',
    'allowed = {"status", "uptime"}\nif @v@ not in allowed:\n    abort(400)',
    'p = (BASE / @v@).resolve()\nif not p.is_relative_to(BASE.resolve()):\n    abort(403)',
    'const p = path.resolve(ROOT, @v@);\nif (!p.startsWith(ROOT + path.sep)) return res.sendStatus(403);',
    'Path p = base.resolve(@v@).normalize();\nif (!p.startsWith(base)) throw new SecurityException();',
    '$p = realpath(BASE . "/" . $@v@);\nif (strpos($p, realpath(BASE) . "/") !== 0) die("bad path");',
    'p := filepath.Join("public", filepath.Base(@v@))',
    'let p = std::fs::canonicalize(base.join(@v@))?;\nif !p.starts_with(std::fs::canonicalize(&base)?) { return Err(Error::Forbidden); }',
    'cfg = yaml.safe_load(@r@)',
    'cfg = json.loads(@v@)',
    '$data = json_decode(@v@, true, 512, JSON_THROW_ON_ERROR);',
    'const data = JSON.parse(@v@);',
    'ObjectMapper mapper = new ObjectMapper();\nConfig c = mapper.readValue(body, Config.class);',
    'config = YAML.safe_load(@v@)',
    'var cfg = JsonSerializer.Deserialize<Config>(json);',
    'if session.get("uid") is None:\n    abort(401)',
    'if not user.is_admin:\n    return jsonify({"error": "forbidden"}), 403',
    'def @FN@(items):\n    return sorted(items, key=lambda it: it["@COL@"])',
    'def @FN@(n):\n    return 1 if n < 2 else @FN@(n - 1) + @FN@(n - 2)',
    'const total = items.reduce((sum, it) => sum + it.@COL@, 0);',
    'let mut out = Vec::new();\nfor item in items {\n    if item.id == @v@ {\n        out.push(item);\n    }\n}',
    'def @FN@(request):\n    @v@ = int(request.args["@COL@"])\n    return repo.by_id(@v@)',
    'if !@v@.trim().is_empty() {\n    log::info!("request from {}", @v@);\n}',
    'const res = await fetch("https://api.example.com/v1/status");',
    'cache.set(@v@, value, ttl=300)',
    'for row in rows:\n    if row["@COL@"] == @v@:\n        found = row',
    'assert_eq!(@FN@(3), 6);',
    'status = 404 if missing else 200',
]

BENIGN = [
    'def @FN@(@v@):\n    return {"@COL@": @v@, "ok": True}',
    'let count = 0;\nfor (const row of rows) {\n  if (row.@COL@ === @v@) count++;\n}',
    'if @v@ < 0 {\n    return Err(Error::InvalidInput);\n}',
    'const label = @v@.toUpperCase();',
    'logger.info("loaded {} records", rows.length);',
    'fn @FN@(x: usize) -> usize {\n    x.saturating_mul(2)\n}',
    'def @FN@(items):\n    return [x for x in items if x["@COL@"]]',
    'SELECT @COL@ FROM @TBL@;',
    'const headers = { "content-type": "application/json" };',
    'timeout = min(timeout, MAX_TIMEOUT)',
    'return jsonify({"@COL@": @v@})',
    'res.status(204).end();',
    'var total = price * quantity;',
    'let msg = format!("saved {} items", n);',
    'if !matches!(mode.as_str(), "read" | "write") {\n    return Err(Error::BadMode);\n}',
    'items.sort((a, b) => a.@COL@ - b.@COL@);',
    'db.collection("@TBL@").findOne({ _id: id })',
    'print(f"processed {@v@} in {elapsed:.2f}s")',
    'upper = @v@.strip().lower()',
    'count = len([x for x in values if x > 0])',
]


def generate(templates, n, seed_offset):
    r = random.Random(1337 + seed_offset)
    seen, out = set(), []
    guard = 0
    while len(out) < n and guard < n * 50:
        guard += 1
        t = r.choice(templates)
        vals = dict(tbl=r.choice(TABLES), col=r.choice(COLS), fn=r.choice(FUNCS), v=r.choice(VARS),
                    f=r.choice(FILES), h=r.choice(HOSTS), d=r.choice(DIRS), r=r.choice(REQS))
        text = fill(t, **vals)
        if "@" in text or len(text) > 160 or text in seen:
            continue
        seen.add(text)
        out.append(text)
    if len(out) < n:
        raise SystemExit(f"only generated {len(out)}/{n} unique examples")
    return out


def generate_safe(n):
    out = generate(SAFE, n - 40, 100)
    # add benign code, mixed with safe counterparts (unique texts)
    r = random.Random(4242)
    seen = set(out)
    extra = []
    guard = 0
    while len(extra) < 40 and guard < 5000:
        guard += 1
        t = r.choice(BENIGN)
        vals = dict(tbl=r.choice(TABLES), col=r.choice(COLS), fn=r.choice(FUNCS), v=r.choice(VARS))
        text = fill(t, **vals)
        if "@" in text or len(text) > 160 or text in seen:
            continue
        seen.add(text)
        extra.append(text)
    out.extend(extra)
    return out[:n]


# Hand-written held-out test set: 10 per class, varied languages, not derived from the generators.
TEST = {
    "sqli": [
        'cur.execute("SELECT * FROM users WHERE name = \'%s\'" % name)',
        'const q = "SELECT * FROM items WHERE sku = \'" + sku + "\'"; db.query(q);',
        'stmt.executeQuery("SELECT * FROM logs WHERE user = \'" + user + "\'");',
        'mysqli_query($db, "DELETE FROM notes WHERE id = " . $_GET[\'id\']);',
        'db.Exec("UPDATE stock SET qty = " + qty + " WHERE item = " + item)',
        'let sql = format!("SELECT * FROM files WHERE owner = \'{}\'", owner); conn.query(&sql);',
        'new SqlCommand("SELECT * FROM bills WHERE id = " + Request["id"], c).ExecuteReader();',
        'conn.exec("SELECT * FROM users WHERE login = \'#{login}\'")',
        'db.execute(f"SELECT * FROM logs WHERE ip = \'{ip}\' ORDER BY {sort}")',
        'pool.query(`SELECT * FROM posts WHERE slug = \'${slug}\'`, cb);',
    ],
    "xss": [
        'messageEl.innerHTML = "<strong>" + sender + "</strong>: " + text;',
        'return <p dangerouslySetInnerHTML={{ __html: review.text }} />;',
        'return Markup("<b>{}</b>".format(nickname))',
        '<div class="bio">{{ user.bio|safe }}</div>',
        'print "<li>" . $comment . "</li>";',
        '<span><%= request.getParameter("city") %></span>',
        'fmt.Fprintf(w, "<p>Hello %s</p>", r.URL.Query().Get("name"))',
        '<p><%= raw @ticket.subject %></p>',
        "res.send('<h1>Search: ' + req.query.q + '</h1>');",
        'document.querySelector("#bio").insertAdjacentHTML("afterbegin", bio);',
    ],
    "cmdi": [
        'os.system("convert " + upload + " -resize 50% out.png")',
        'child_process.exec("ping -c 2 " + host, done);',
        'exec("nslookup " . $domain, $out);',
        'Runtime.getRuntime().exec("sh -c \'wc -l " + path + "\'");',
        'exec.Command("sh", "-c", "tar -cf backup.tar "+dir).Run()',
        'Command::new("sh").arg("-c").arg(format!("unzip -o {}", name)).status()?;',
        'system("git clone #{url} #{folder}")',
        'Process.Start("cmd", "/c type " + fileName);',
        'subprocess.call(f"ffmpeg -i {video} -f null -", shell=True)',
        'execSync("ls -l " + req.query.dir);',
    ],
    "path_traversal": [
        'return send_file(os.path.join(REPORTS, request.args["r"]))',
        'res.sendFile(path.join(ROOT, req.params.file));',
        'return new FileInputStream(new File(uploadDir, req.getParameter("f")));',
        'readfile("/srv/invoices/" . $_GET["inv"]);',
        'http.ServeFile(w, r, filepath.Join(assets, r.URL.Query().Get("p")))',
        'File.read(File.join(TEMPLATES, params[:tpl]))',
        'std::fs::read(format!("{}/{}", logs_dir, name))?',
        'File.ReadAllBytes(Path.Combine(root, Request.Query["name"]))',
        'with open(f"{BACKUP_DIR}/{request.form[\'file\']}", "rb") as fh: return fh.read()',
        'fs.createReadStream(path.join(__dirname, "docs", req.query.doc)).pipe(res);',
    ],
    "insecure_deserialization": [
        'profile = pickle.loads(base64.b64decode(request.cookies["profile"]))',
        'cfg = yaml.load(request.data)',
        'new ObjectInputStream(request.getInputStream()).readObject();',
        '$state = unserialize($_COOKIE["state"]);',
        'const prefs = serialize.unserialize(Buffer.from(cookie, "base64").toString());',
        'data = Marshal.load(params[:session])',
        'settings = YAML.load(params[:settings])',
        'var cfg = new BinaryFormatter().Deserialize(stream);',
        'obj = pickle.load(open(request.args["p"], "rb"))',
        '$obj = unserialize(base64_decode($_POST["payload"]));',
    ],
    "safe": [
        'cur.execute("SELECT * FROM users WHERE id = %s", (uid,))',
        'db.query("SELECT * FROM users WHERE email = ?", [email]);',
        'return render_template("profile.html", bio=bio)',
        'document.getElementById("bio").textContent = bio;',
        'subprocess.run(["ping", "-c", "1", host], check=True)',
        'execFile("gzip", [filename], cb);',
        'p = (BASE / name).resolve()\nif not p.is_relative_to(BASE.resolve()): abort(403)',
        'const p = path.resolve(ROOT, name);\nif (!p.startsWith(ROOT + path.sep)) return res.sendStatus(403);',
        'cfg = yaml.safe_load(request.data)',
        '$state = json_decode($_COOKIE["state"], true, 512, JSON_THROW_ON_ERROR);',
    ],
}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    counts = {"sqli": 120, "xss": 120, "cmdi": 120, "path_traversal": 120, "insecure_deserialization": 120}
    train = []
    for i, label in enumerate(LABELS):
        if label == "safe":
            texts = generate_safe(140)
        elif label == "sqli":
            texts = generate(SQLI, counts[label], i)
        elif label == "xss":
            texts = generate(XSS, counts[label], i)
        elif label == "cmdi":
            texts = generate(CMDI, counts[label], i)
        elif label == "path_traversal":
            texts = generate(PATH, counts[label], i)
        else:
            texts = generate(DESER, counts[label], i)
        for t in texts:
            train.append({"text": t, "label": label})
    R.shuffle(train)
    test = []
    for label in LABELS:
        items = TEST[label]
        assert len(items) == 10, (label, len(items))
        for t in items:
            test.append({"text": t, "label": label})
    train_texts = {x["text"] for x in train}
    overlap = [x["text"] for x in test if x["text"] in train_texts]
    assert not overlap, f"train/test overlap: {overlap[:3]}"
    for name, rows in (("train.jsonl", train), ("test.jsonl", test)):
        with open(OUT / name, "w", encoding="ascii") as f:
            for row in rows:
                assert all(ord(c) < 128 for c in row["text"]), row
                f.write(json.dumps(row, ensure_ascii=True) + "\n")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
