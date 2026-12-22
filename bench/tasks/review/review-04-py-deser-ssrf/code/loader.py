import pickle
import requests
from flask import Flask, request

app = Flask(__name__)

@app.route("/import", methods=["POST"])
def import_state():
    blob = request.get_data()
    state = pickle.loads(blob)
    return {"keys": list(state.keys())}

@app.route("/fetch")
def fetch():
    url = request.args.get("url", "")
    resp = requests.get(url, timeout=5)
    return {"status": resp.status_code, "bytes": len(resp.content)}
