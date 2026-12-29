// Exercise each queue through createFeishuApi, including its wrapping of network errors.
const http = (status,code = 1,data) => () => Response.json({ code,data },{ status });
const network = code => () => { throw Object.assign(new Error(),{ cause:{ code } }); };
const unknown = [
  ...[500,502,503,504,408].map(status => [String(status),http(status)]),
  ['500 with permission code',http(500,99991672)],
  ['503 with rate code',http(503,99991400)],
  ['missing id',http(200,0)], ['internal error',http(200,1255001)],
  ['invalid id',http(403,99991672,{ message_id:'bad' })],
  ['possible receipt',http(200,99991663,{ message_id:'om_possible' })],
  ['json',() => new Response('{')], ['json 429',() => new Response('{',{status:429})],
  ...['ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_BODY_TIMEOUT'].map(code => [code,network(code)]),
  ...['TimeoutError','AbortError'].map(name => [name,() => { throw new DOMException('',name); }]),
];
const failed = [
  ...[429,400,401,404,409,422].map(status => [String(status),http(status)]),
  ...[99991663,99991400,230001,99992402].map(code => ['200 / '+code,http(200,code)]),
  ...['ENOTFOUND','ECONNREFUSED'].map(code => [code,network(code)]),
];
export const deliveryMatrix = [
  { label:'403', post:http(403), expected:'blocked' },
  { label:'200 / 99991672', post:http(200,99991672), expected:'blocked' },
  ...unknown.map(([label,post]) => ({ label,post,expected:'unknown' })),
  ...failed.map(([label,post]) => ({ label,post,expected:'failed' })),
];
