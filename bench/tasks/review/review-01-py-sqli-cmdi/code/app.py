from flask import Flask, request
import os
import sqlite3

app = Flask(__name__)

@app.route("/user")
def get_user():
    name = request.args.get("name", "")
    conn = sqlite3.connect("users.db")
    cur = conn.cursor()
    query = f"SELECT * FROM users WHERE name = '{name}'"
    cur.execute(query)
    rows = cur.fetchall()
    return {"users": rows}

@app.route("/ping")
def ping():
    host = request.args.get("host", "127.0.0.1")
    os.system("ping -c 1 " + host)
    return {"ok": True}
