"""One model-requested tool, a local result, and a follow-up Converse turn."""
from pathlib import Path
import os,sys
from dotenv import load_dotenv
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/"backend"))
load_dotenv(root/".env")
from app.bedrock import runtime,diagnosis

def main():
    client=runtime()
    model=os.environ["BEDROCK_MODEL_ID"]
    cfg={"tools":[{"toolSpec":{"name":"get_activity","description":"Return the configured workout activity.","inputSchema":{"json":{"type":"object","properties":{},"additionalProperties":False}}}}]}
    messages=[{"role":"user","content":[{"text":"Call get_activity with an empty object to find the workout activity. After the tool result, give the activity in one word."}]}]
    def converse():
        return client.converse(modelId=model,messages=messages,toolConfig=cfg,inferenceConfig={"maxTokens":150,"temperature":0})["output"]["message"]
    turn=converse()
    use=next((v["toolUse"] for v in turn["content"] if "toolUse" in v),None)
    if not use or use["name"]!="get_activity" or use["input"]!={}:raise ValueError("Missing expected native tool request")
    messages.extend([turn,{"role":"user","content":[{"toolResult":{"toolUseId":use["toolUseId"],"content":[{"json":{"activity":"cycling"}}]}}]}])
    if not any("cycling" in b.get("text","").lower() for b in converse()["content"]):raise ValueError("Tool result not acknowledged")
    print("Bedrock Converse verified: get_activity requested, executed and acknowledged.")
if __name__=="__main__":
    try:main()
    except Exception as exc:
        sys.exit(diagnosis(exc))
