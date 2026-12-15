// Isolated ACP fixture. Real conversation creation times out before a prompt.
const {createInterface} = require('node:readline');
if (process.argv.includes('models')) { console.log('fixture-model'); process.exit(0); }
createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line);
  if (id === undefined) return;
  const reply = method === 'initialize' ? {result:{protocolVersion:1}} :
    method === 'session/list' ? {result:{sessions:[]}} :
    method === 'session/close' ? {result:{}} :
    method === 'session/new' && params.cwd.includes('nitra-agy-options-') ? {result:{sessionId:'options',models:{currentModelId:'fixture-model',availableModels:[{modelId:'fixture-model',name:'Fixture model'}]}}} :
    method === 'session/new' ? {error:{code:-32603,message:'context deadline exceeded'}} :
    {error:{code:-32601,message:'Unexpected method: '+method}};
  console.log(JSON.stringify({jsonrpc:'2.0',id,...reply}));
});
