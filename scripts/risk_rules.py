import re

def classify(title, body):
    """Use issuer statements, not just titles. Preserve evidence independently by case."""
    body=re.sub(r'\s+','',body).replace('＊','*').replace('｡','。')
    title=re.sub(r'\s+','',title)
    signals=[]
    personal=r'股东|实控人|实际控制人|董事|监事|高管|高级管理人员|个人|子公司|控股方'
    joint=r'公司(?:及|与|和|、)(?:其|公司)?(?:控股股东|董事|实际控制人|相关人员)'
    individual=re.search(personal,title) and not re.search(joint,title)
    if re.search('制度|管理办法|专项核查|最近五年被',title): return []
    if individual and not re.search(r'对(?:本公司|公司)(?:和|及|、|立案)|公司因涉嫌',body): return []
    if re.search('监管工作函',title) and not re.search('立案告知书|行政处罚事先告知书',title): return []
    def emit(kind,level,msg,evidence):
        signals.append(dict(risk_type=kind,risk_level=level,risk_reason=msg,evidence=evidence[:220]))
    lines=re.split('[。；！？]',body)
    def positive(pattern):
        for line in lines:
            for m in re.finditer(pattern,line):
                prefix=line[max(0,m.start()-23):m.start()]
                if re.search(r'(?:不|未|无|没有|非|不存在|避免|尚未|假如|若|是否|如因)[^，：、]{0,14}$',prefix): continue
                if re.search(r'如(?:果|公司)|若公司|并不意味着|不涉及|不触及|不会被|不存在.{0,6}情形|不构成',line): continue
                if not re.search('公司|本次|股票|本所|本集团|证监会',line): continue
                return line[max(0,m.start()-75):m.end()+80]
        return ''
    if re.search('立案|调查|行政处罚|违法违规|财务造假|虚假记载|不予处罚',title):
        closed=positive(r'(?:终止调查|调查终结|调查结束|不予行政处罚决定书|行政处罚决定书)')
        final=closed and re.search(r'终止调查|调查终结|调查结束|(?:不予)?行政处罚决定书',title)
        target=positive(r'(?:本公司|公司)(?:因|及|涉嫌|被|[于在].{0,32}收到|收到).{0,95}(?:立案|涉嫌)|对(?:公司|本公司)(?:立案|进行立案)')
        if target and not re.search(joint,title) and re.search(r'公司(?:的)?(?:控股股东|董事|实际控制人|子公司)',target) and not re.search('公司因涉嫌|对公司立案',target): target=''
        if final and not individual and '事先告知' not in title:
            emit('调查',0,'调查已有终结或处罚决定',closed)
        elif target and '立案' in body:
            fraud=positive(r'涉嫌.{0,30}(?:财务造假|财务数据.{0,6}虚假记载|定期报告.{0,16}虚假记载)|(?:年[度报]|定期报告).{0,24}虚假记载')
            emit('调查',2 if fraud else 1,'涉嫌财务信息失实，尚非认定' if fraud else '公司被立案调查，尚非违法认定',fraud or target)
    if re.search('警示|退市|处罚|终止上市|立案|调查|ST',title):
        if positive(r'公司股票(?:简称)?将(?:被|变更为|实施)\*?ST') and '撤销' not in title:
            emit('退市风险警示' if '*ST' in body else '其他风险警示',3,'已公告即将实施风险警示',title)
        for kind in ['退市风险警示','其他风险警示','重大违法强制退市']:
            lifted=positive('撤销(?:对公司股票|公司股票|股票|实施的)?'+kind)
            if kind=='其他风险警示' and '撤销退市风险警示及其他风险警示' in body: lifted=title
            if lifted and not re.search('继续.*'+kind,title) and '撤销' in title and not re.search('申请|拟|未获',title) and not re.search('申请撤销|拟撤销',lifted):
                emit(kind,0,'已撤销'+kind,lifted)
                continue
            evidence=positive(r'(?:将被|将于.{0,30}|被|叠加|继续|已|决定对公司股票|触及|符合)(?:实施|实行)?'+kind+r'|(?:可能|存在).{0,8}触及'+kind)
            if kind=='重大违法强制退市' and re.search('触及.{0,45}重大违法强制退市',body) and ('立案' in title or '处罚' in title) and not re.search('不触及|不会触及|不涉及',body): evidence='公告提示可能触及重大违法强制退市，尚非退市认定'
            if evidence and not re.search('不触及.{0,18}'+kind+'|不(?:会|涉及).{0,16}'+kind,body):
                emit(kind,3,('公告提示可能触及重大违法强制退市，尚非退市认定' if kind=='重大违法强制退市' else kind+'相关风险提示'),evidence)
        if '终止上市' in title and positive('本所决定终止公司股票上市|公司股票已被终止上市|公司收到.{0,25}终止上市决定'):
            emit('终止上市',3,'终止上市事项',title)
    for kind,pattern,level in [
        ('财报内控',r'(?:内部控制|财务报表).{0,36}(?:否定意见|无法表示意见|重大缺陷)|(?:否定意见|无法表示意见).{0,20}内部控制',2),
        ('会计差错',r'(?:重大|前期)会计差错更正.{0,40}追溯调整|重大会计差错更正',1),
        ('资金占用',r'(?:存在|构成|形成|涉及|发生|发现).{0,14}(?:重大|非经营性)资金占用',1),('违规担保',r'(?:存在|构成|形成|发生|发现).{0,10}违规担保',1)]:
        if not re.search(pattern+'|'+kind+'|非标|内控|审计意见|内部控制',title): continue
        proof=positive(pattern)
        if proof and re.search('已全部清偿|占用资金已全部归还|已全部解除|整改已完成',proof):
            emit(kind,0,kind+'已处置',proof)
        elif proof: emit(kind,level,kind+'事项需核查',proof)
    if '事先告知' in title and not individual and positive(r'(?:公司股票|本次违法|本次事项).{0,40}(?:触及|符合).{0,30}风险警示') and not any(s['risk_level']==3 for s in signals):
        emit('其他风险警示',3,'事先告知书明确提示触及警示条件',title)
    if '终止调查' in title and '终止调查' in body and not individual and not re.search('未终止调查',body):
        emit('重大违法强制退市',0,'调查终止',title)
    filed=re.search(r'(20\d\d)年(\d{1,2})月(\d{1,2})日(?:起)?(?:对本?公司|决定对本?公司)(?:进行)?立案',body)
    receipt=re.search(r'(20\d\d)年(\d{1,2})月(\d{1,2})日(?:收到|收悉).{0,70}立案告知书',body)
    ref=re.search(r'证监立案字[〔【\[]?(\d{5,18})',body)
    for s in signals:
        if s['risk_type']=='调查':
            if ref: s['case_ref']=ref.group(1)
            if receipt: s["received_date"]='%04d-%02d-%02d'%tuple(map(int,receipt.groups()))
        if s['risk_type']=='调查' and filed:
            s['filing_date']='%04d-%02d-%02d'%tuple(map(int,filed.groups()))
    return signals

def materialize(row):
    events=[]
    for key,doc in sorted(row['history'].items(),key=lambda kv:(kv[1]['announcement_date'],kv[0])):
        for s in doc['signals']:
            kind=s['risk_type']
            same=[e for e in events if e['risk_type']==kind and e['case_status']!='已结束']
            if s.get('case_ref'):
                same=[e for e in same if not e.get('case_ref') or e['case_ref']==s['case_ref']]
            if not s['risk_level']:
                if len(same)==1:
                    same[0].update(case_status='已结束',latest_progress=doc['title'],source_url=doc['source_url'],announcement_date=doc['announcement_date'],updated_at=doc['updated_at'])
                continue
            if same and ((s.get('case_ref') and same[-1].get('case_ref')==s.get('case_ref')) or kind in ('其他风险警示','退市风险警示','重大违法强制退市') or '进展' in doc['title'] or '提示性' in doc['title']):
                if s['risk_level'] > same[-1]['risk_level']:
                    same[-1].update(risk_reason=s['risk_reason'],evidence=s['evidence'])
                same[-1].update(latest_progress=doc['title'],announcement_date=doc['announcement_date'],source_url=doc['source_url'],risk_level=max(same[-1]['risk_level'],s['risk_level']),updated_at=doc['updated_at'])
                continue
            events.append(dict(**s,stock_code=row['stock_code'],stock_name=row['stock_name'],investigation_target='公司',
                case_status='调查中' if kind=='调查' else '持续关注',latest_progress=doc['title'],
                announcement_date=doc['announcement_date'],source_url=doc['source_url'],updated_at=doc['updated_at']))
    for e in events: e.setdefault("filing_date",None)
    return events
