"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const topListeners = [];
const bgListeners = [];
const fakeWindow = {};
fakeWindow.top = fakeWindow;
const topSandbox = {
  console, Date, Math, Map, Set, Object, String, Number, Array, RegExp, Promise,
  URL, location: { href: "https://claude.ai/chat/abcdef12", pathname: "/chat/abcdef12", origin: "https://claude.ai" },
  document: { addEventListener(){}, removeEventListener(){}, documentElement: null },
  window: fakeWindow,
  browser: { runtime: { onMessage: { addListener(fn){ topListeners.push(fn); } } } }
};
topSandbox.globalThis = topSandbox;
vm.runInNewContext(fs.readFileSync(path.join(root,"content.js"),"utf8"),topSandbox,{filename:"content.js"});

const backgroundSandbox = {
  console, Date, Math, URL, Promise, Object, String, Number, Array, RegExp, importScripts() {},
  browser: {
    tabs: {
      onUpdated:{addListener(){}}, onRemoved:{addListener(){}},
      async sendMessage(tabId,message,options){
        assert.equal(tabId,77);
        assert.equal(options?.frameId,0);
        let result;
        for(const listener of topListeners) {
          let sentResponse;
          let responseSent = false;
          const maybe=listener(message,{id:"test-extension"},value=>{ sentResponse=value; responseSent=true; });
          if(maybe && typeof maybe.then === "function") {
            const promiseValue = await maybe;
            if(promiseValue !== undefined) result = promiseValue;
          }
          if(responseSent) result = sentResponse;
        }
        return result;
      }
    },
    storage:{session:{async get(){return{}},async remove(){},async set(){return{} }}},
    runtime:{onMessage:{addListener(fn){bgListeners.push(fn)}}}
  }
};
backgroundSandbox.globalThis=backgroundSandbox;
vm.runInNewContext(fs.readFileSync(path.join(root,"background.js"),"utf8"),backgroundSandbox,{filename:"background.js"});
const bgSend=async(message,sender)=>{
  let result;
  for(const listener of bgListeners){const maybe=listener(message,sender);if(maybe!==undefined)result=await maybe;}
  return result;
};

(async()=>{
  const sender={tab:{id:77,url:"https://claude.ai/chat/abcdef12"},frameId:5,url:"https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com/widget"};
  const assets=[
    {mime:"image/svg+xml",size:1_200_000},
    {mime:"image/png",size:360_000},
    {mime:"image/bmp",size:6_300_000},
    {mime:"image/jpeg",size:206_000}
  ];
  let expectedChars=0, chunksSent=0;
  for(let index=0;index<assets.length;index++){
    const item=assets[index];
    const dataUrl=`data:${item.mime};base64,`+"A".repeat(item.size);
    const transferId=`transfer-${index}-abcdef`;
    const chunkSize=192_000;
    const chunks=[];
    for(let offset=0;offset<dataUrl.length;offset+=chunkSize)chunks.push(dataUrl.slice(offset,offset+chunkSize));
    let ack=await bgSend({type:"CLAUDE_EXPORTER_FRAME_ASSET_BEGIN",transferId,assetIndex:index,totalLength:dataUrl.length,chunkCount:chunks.length,meta:{name:`asset-${index}`,mimeType:item.mime,width:1536,height:1024}},sender);
    assert.equal(ack?.ok,true,`begin failed for ${item.mime}: ${ack?.error}`);
    for(let chunkIndex=0;chunkIndex<chunks.length;chunkIndex++){
      ack=await bgSend({type:"CLAUDE_EXPORTER_FRAME_ASSET_CHUNK",transferId,chunkIndex,chunk:chunks[chunkIndex]},sender);
      assert.equal(ack?.ok,true,`chunk failed for ${item.mime}: ${ack?.error}`);
      chunksSent++;
    }
    ack=await bgSend({type:"CLAUDE_EXPORTER_FRAME_ASSET_END",transferId},sender);
    assert.equal(ack?.ok,true,`end failed for ${item.mime}: ${ack?.error}`);
    expectedChars+=dataUrl.length;
  }
  const state=topSandbox.__claudeExporterFrameAssetTransferState_v014;
  assert.equal(state.completed.length,4,"all four iframe image assets must arrive in the top frame");
  assert.equal(state.completed.map(x=>x.item.mimeType).sort().join(","),"image/bmp,image/jpeg,image/png,image/svg+xml");
  assert.equal(state.completed.reduce((n,x)=>n+x.item.dataUrl.length,0),expectedChars);
  assert.equal(state.counters.completed,4);
  assert.equal(state.counters.chunks,chunksSent);
  const rejected=await bgSend({type:"CLAUDE_EXPORTER_FRAME_ASSET_BEGIN",transferId:"transfer-bad-origin",assetIndex:0,totalLength:30,chunkCount:1,meta:{mimeType:"image/png"}},{tab:{id:77,url:"https://claude.ai/chat/abcdef12"},frameId:6,url:"https://evil.example/widget"});
  assert.equal(rejected?.ok,false,"unapproved iframe origins must be rejected");
  const wrongChat=await bgSend({type:"CLAUDE_EXPORTER_FRAME_ASSET_BEGIN",transferId:"transfer-wrong-chat",assetIndex:0,totalLength:30,chunkCount:1,meta:{mimeType:"image/png"}},{tab:{id:77,url:"https://claude.ai/chat/9999abcd"},frameId:7,url:sender.url});
  assert.equal(wrongChat?.ok,false,"assets from another Claude conversation must be rejected by the top frame");
  assert.equal(state.completed.every(x=>x.conversationKey==="abcdef12"),true,"transfers must be bound to the active conversation");
  console.log(JSON.stringify({test:"MCP iframe chunk transfer to top frame",status:"PASS",images:state.completed.length,chunks:chunksSent,charactersTransferred:expectedChars,includesLargeBmp:true,unapprovedOriginRejected:true,wrongConversationRejected:true}));
})().catch(error=>{console.error(error);process.exitCode=1;});
