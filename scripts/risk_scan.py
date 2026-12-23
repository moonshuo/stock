"""CNINFO disclosure scan. A symbol is complete only after all pages and selected PDFs succeed."""
import datetime as dt
import json, os, re, subprocess, time, tempfile, urllib.request, urllib.parse
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from risk_rules import classify, materialize

ROOT = Path("data/risk_cache")
TODAY = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
SITE = "https://www.cninfo.com.cn"
INDEX = SITE + "/new/data/szse_stock.json"
QUERY = SITE + "/new/hisAnnouncement/query"
TITLE = re.compile(r"立案|调查|处罚|风险警示|重大违法|退市|终止上市|财务造假|虚假记载|会计差错|追溯调整|资金占用|违规担保|无法表示|否定意见|内部控制.*(?:异常|缺陷|非标|否定|无法)|非标准|责令改正|违法违规|监管工作函|不予处罚|审计意见|风险提示.*(?:财务|警示|违法)")
def fetch(url, form=None):
    for i in range(3):
        try:
            req = urllib.request.Request(url, urllib.parse.urlencode(form).encode() if form else None,
                 headers={"User-Agent":"Mozilla/5.0", "Referer":SITE+"/new/commonUrl/pageOfSearch?url=disclosure/list/search"})
            with urllib.request.urlopen(req,timeout=15) as f:
                if not f.url.startswith((SITE+"/","https://static.cninfo.com.cn/")):
                    raise ValueError("unexpected source")
                data = f.read(16000001)
                if not data or len(data)>16000000: raise ValueError("empty or oversized response")
                return data if url.endswith((".PDF",".pdf")) else json.loads(data)
        except Exception:
            if i==2: raise
            time.sleep(1+i)

def notices(code, org, start):
    seen=set()
    for page in range(1,101):
        result=fetch(QUERY,dict(pageNum=page,pageSize=30,column="szse",tabName="fulltext",
            plate="",stock=code+","+org,secid="",category="",trade="",searchkey="",
            seDate=str(start)+"~"+str(TODAY),sortName="",sortType="",isHLtitle="true"))
        total=int(result["totalAnnouncement"])
        if not total and (TODAY-start).days>300: raise ValueError("empty history")
        for a in result["announcements"] or []:
            if a["secCode"]!=code: raise ValueError("wrong issuer")
            k=str(a["announcementId"])
            if k in seen: continue
            seen.add(k)
            title=re.sub("<[^>]+>","",a["announcementTitle"])
            # Routine related-party schedules are not allegations of capital occupation.
            routine = re.search("资金占用.*(?:关联资金|专项|汇总表|情况表|核查意见)|资金占用及对外担保|非经营性资金占用.*往来|(?:可转债|债券).*退市",title)
            if TITLE.search(title) and not (routine and not re.search("整改|违规|立案|处罚|清偿|警示|风险提示",title)):
                yield k,title,a["adjunctUrl"]
        if len(seen)==total: return
        if page*30>=total: break
        time.sleep(.25)
    raise ValueError("incomplete pagination")

def extract(link):
    pdf=fetch(link)
    if not pdf.startswith(b"%PDF"): raise ValueError("not PDF")
    data=subprocess.run(["pdftotext","-f","1","-l","60","-","-"],input=pdf,
        capture_output=True,timeout=18,check=True).stdout.decode()
    text=re.sub(r"\s+","",data)
    if len(re.findall(r"[\u4e00-\u9fff]",text))<80: raise ValueError("PDF text unavailable")
    return text

def save(path, value):
    with tempfile.NamedTemporaryFile("w",dir=ROOT,delete=False) as f:
        json.dump(value,f,ensure_ascii=False)
    os.replace(f.name,path)

def scan(code, index, force=False):
    path=ROOT/(code+".json")
    old=json.loads(path.read_text()) if path.exists() else {}
    if not force and time.time()-old.get("attempt",0)<(3600 if old.get("error") else 86400): return
    history=old.get("history",{})
    row=dict(old,stock_code=code,attempt=time.time(),history=history)
    try:
        item=index[code]
        row["stock_name"]=item["zwjc"]
        start=dt.date.fromisoformat(old["through"])-dt.timedelta(days=7) if old.get("through") else TODAY-dt.timedelta(days=1096)
        errors=[]
        for k,title,part in notices(code,item["orgId"],start):
            if k in history: continue
            if not re.fullmatch(r"finalpage/\d{4}-\d\d-\d\d/\d+\.[pP][dD][fF]",part):
                errors.append("附件格式异常"); continue
            link="https://static.cninfo.com.cn/"+part
            try:
                body=extract(link)
                if code not in body[:2500] and item["zwjc"].replace("*ST","").replace("ST","") not in body[:2500]:
                    raise ValueError("issuer unclear")
                date=part.split("/")[1]
                history[k]={"announcement_date":date,"title":title,"source_url":link,
                    "signals":classify(title,body),"updated_at":dt.datetime.now(dt.timezone.utc).isoformat()}
            except Exception as e:
                errors.append(k+":"+type(e).__name__)
        if errors: raise ValueError(", ".join(errors[:4]))
        row.update(through=str(TODAY),error=None,updated_at=dt.datetime.now(dt.timezone.utc).isoformat())
    except Exception as e:
        row["error"]=str(e)[:180]
    row["events"]=materialize(row)
    save(path,row)
    print(code,len(history),row.get("error") or "ok",len(row["events"]),flush=True)

def main():
    ROOT.mkdir(exist_ok=True)
    codes=set()
    def visit(obj):
        if isinstance(obj,list):
            for v in obj: visit(v)
        elif isinstance(obj,dict):
            if re.fullmatch("[0-9]{6}",str(obj.get("stock_code"))): codes.add(obj["stock_code"])
            for v in obj.values(): visit(v)
    visit(json.loads(Path("data/custom_topics.json").read_text()))
    manual=ROOT/"refresh"
    force=manual.exists()
    manual.unlink(missing_ok=True)
    due=[]
    for code in sorted(codes):
        f=ROOT/(code+".json")
        old=json.loads(f.read_text()) if f.exists() else {}
        if force or time.time()-old.get("attempt",0)>=(3600 if old.get("error") else 86400): due.append(code)
    if not due: return
    try:
        index={i["code"]:i for i in fetch(INDEX)["stockList"] if i["category"]=="A股"}
    except Exception:
        index={}
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(lambda c:scan(c,index,force),due))
if __name__=="__main__": main()
