import unittest, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from risk_rules import classify, materialize

class Rules(unittest.TestCase):
    def test_person(self):
        self.assertFalse(classify("关于控股股东收到立案告知书","本公司控股股东涉嫌信息披露违法违规被立案调查。"))
        self.assertFalse(classify("监管工作函","公司收到交易所监管工作函。"))
    def test_negation(self):
        s=classify("行政处罚事先告知书","本公司不触及退市风险警示，不会被实施其他风险警示。")
        self.assertFalse(s)
        self.assertFalse(classify("关于行政处罚决定书","公司收到行政处罚决定书。")[0]['risk_level'])
    def test_investigation(self):
        self.assertEqual(classify("公司立案告知书","因公司涉嫌信息披露违法违规，证监会决定对公司立案。")[0]["risk_level"],1)
        self.assertEqual(classify("关于立案调查","公司因涉嫌定期报告财务数据虚假记载被立案。")[0]["risk_level"],2)
        self.assertEqual(classify("关于重大会计差错更正","公司发生重大会计差错更正及追溯调整。")[0]["risk_level"],1)
        self.assertEqual(classify("关于内部控制","本公司内部控制被出具否定意见。")[0]["risk_level"],2)
    def test_closure(self):
        docs={}
        for i,(title,body) in enumerate([("立案告知书","公司因涉嫌财务造假被立案。"),("其他风险警示","公司股票将被实施其他风险警示。"),("终止调查","公司收到终止调查决定书。")]):
            docs[str(i)]=dict(title=title,announcement_date=str(i),updated_at=str(i),source_url="test",signals=classify(title,body))
        rows=materialize(dict(history=docs,stock_code="000000",stock_name="单元测试"))
        self.assertEqual([r['risk_type'] for r in rows if r['case_status']!='已结束'],['其他风险警示'])
if __name__=="__main__": unittest.main()
