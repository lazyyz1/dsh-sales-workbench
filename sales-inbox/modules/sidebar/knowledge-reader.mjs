import { setTimeout as delay } from 'node:timers/promises';
import { flattenBlocks } from '../../feishu-reply-knowledge.mjs';
import { isFeishuPermissionDenied } from '../../feishu-api.mjs';
import { retiredTables } from '../../retired-tables.mjs';

const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
// 旧快照可以继续服务，但编辑时间和 revision 都不能阻止下一次重建标题路径。
export const hasSectionPaths=content=>content?.rows?.every(row=>Array.isArray(row.sectionPath));
const invalid = reason => Object.assign(new Error('知识来源无法核实'), { reason });
const scopes = { wiki:'wiki:wiki:readonly', docx:'docx:document:readonly',
  sheet:'sheets:spreadsheet:readonly', bitable:'bitable:app:readonly' };
const protectedTitle = /一户一档|客户(?:档案|台账|总表|跟进总表|明细表|信息表|数据|名单|跟进记录)|销售业绩表|订单明细|员工花名册|回款表|人员日报|销售日报|工作详报|待入库|待审核|历史归档|旧语料|旧价格|旧话术|已退役|^99[_\s.-]/;
const sensitiveFields = /客户(?:ID|编号|姓名|名称|手机号|电话|微信|负责人)|外部联系人|员工(?:ID|工号|姓名)|销售人员姓名|企微账号|open_?id|external_?userid|手机号|身份证号|^电话$|跟进记录|最近跟进时间|成交金额/i;
const sensitiveHeader = name => sensitiveFields.test(String(name).normalize('NFKC').replace(/\s+/g,''));
const unsafe = text => protectedTitle.test(String(text).normalize('NFKC').replace(/\s+/g,''));
const publicTable = /知识|资料|产品|课程|定价|报价|价格|价目|卖点|介绍|案例|复盘|指南|说明|规则|原则|政策|话术|问答|问题|答案|行业|痛点|赛道|权益|讲师|教程|手册|目录|FAQ/i;
function checkTable(title,fields) {
  if (fields.some(sensitiveHeader) || !publicTable.test([title,...fields].join(' ')))
    throw invalid('表格归属无法确认或含业务字段，已隔离');
}

export function readIssue(error,type) {
  if (isFeishuPermissionDenied(error)) return { reason:'应用缺少读取权限或资源未授权', scopes:error.missingScopes?.length ? error.missingScopes : [scopes[type]] };
  if (error?.missing || error?.status === 404) return { reason:'原件不存在或不可见' };
  if (error?.reason) return { reason:error.reason };
  return { reason:error?.status === 429 ? '飞书限流' : '飞书暂不可用', temporary:true };
}

// 同一实例串行读取。每次请求（包括限流重试）都通过同一节流器，不与业务写表共享重试状态。
export function spaceReader({ app, now, sleep=delay }) {
  let next=0;
  async function get(path,signal) {
    for (let attempt=0;;attempt++) {
      signal.throwIfAborted();
      if (next>now()) await sleep(next-now(),undefined,{ signal });
      signal.throwIfAborted();
      next=now()+650;
      try {
        const result=await app().authorized(path,{ method:'GET', retryLimit:0,signal });
        if (!result?.data || typeof result.data !== 'object') throw invalid('飞书返回不完整');
        return result.data;
      } catch (error) {
        if (error.status!==429) throw error;
        next=Math.max(next,now()+Math.max(1000*2**attempt,(error.retrySeconds || 0)*1000));
        if (attempt>=2) throw error;
      }
    }
  }
  async function pages(path,params,signal) {
    const items=[], cursors=new Set();
    let cursor;
    do {
      const query=new URLSearchParams({ ...params, ...(cursor && {page_token:cursor}) });
      const page=await get(path+'?'+query,signal);
      if (typeof page.has_more!=='boolean' || !(Array.isArray(page.items) || page.items==null && !page.has_more && !page.total))
        throw invalid('飞书分页结果不完整');
      items.push(...(page.items || []));
      cursor=page.has_more ? page.page_token : null;
      if (page.has_more && (typeof cursor!=='string'|| !cursor || cursors.has(cursor))) throw invalid('飞书分页游标异常');
      cursors.add(cursor);
    } while(cursor);
    return items;
  }

  async function discover(scope,signal) {
    const queue=[{parent:'',path:[]}], seen=new Set(), nodes=[], issues=[];
    const denied=scope.denied ?? new Set(scope.excluded);
    for (const {parent,path} of queue) {
      let children;
      try {
        children=await pages('/wiki/v2/spaces/'+scope.space+'/nodes',
          {page_size:50,...(parent && {parent_node_token:parent})},signal);
      } catch (error) {
        if (!parent || !isFeishuPermissionDenied(error)) throw error;
        issues.push({title:path.join(' / '),...readIssue(error,'wiki')});
        continue;
      }
      for (const node of children) {
        const {node_token:key,obj_token:object,obj_type:type,title,has_child:hasChildren}=node;
        if (!id(key) || seen.has(key) || node.space_id!=null && String(node.space_id)!==scope.space ||
            (node.parent_node_token || '')!==parent) throw invalid('目录归属不明或扫描期间发生移动');
        seen.add(key);
        if (denied.has(key) || denied.has(object) || unsafe(title)) {
          denied.add(key);
          if (object) denied.add(object);
          continue;
        }
        if (node.node_type && node.node_type!=='origin' || node.origin_node_token && node.origin_node_token!==key ||
            node.origin_space_id && String(node.origin_space_id)!==scope.space) {
          issues.push({reason:'跳过来源不可核实的快捷方式'});
          continue;
        }
        if (!id(object) || !id(type) || typeof title!=='string' || !title.trim() || typeof hasChildren!=='boolean') {
          issues.push({reason:'节点标识或层级不完整，已跳过该分支'});
          continue;
        }
        const location=[...path,title.trim()];
        nodes.push({key,object,type,title:title.trim(),path:location.join(' / '),edited:node.obj_edit_time || null,
          url:scope.origin+'/wiki/'+key});
        if (hasChildren) queue.push({parent:key,path:location});
      }
    }
    if (scope.required.some(key=>!seen.has(key))) throw invalid('无法在空间内核对必要的排除根节点');
    const objects=new Set();
    for (const node of nodes) {
      if (objects.has(node.object) || denied.has(node.object)) throw invalid('目录中存在重复对象或受限引用');
      objects.add(node.object);
    }
    return {nodes,issues};
  }

  async function docx(node,prior,signal) {
    const path='/docx/v1/documents/'+node.object;
    const {document}=await get(path,signal);
    const revision=document?.revision_id;
    if (!Number.isInteger(revision) || document.document_id && document.document_id!==node.object) throw invalid('文档版本不可核实');
    if (prior?.revision===revision && hasSectionPaths(prior)) return prior;
    const blocks=await pages(path+'/blocks',{page_size:500,document_revision_id:revision},signal);
    const rows=[],headings=[],unsupported=new Set();
    for (const block of blocks) {
      for (const key of ['image','file','mindnote','board','sheet','bitable','diagram','iframe','synced_block','view']) {
        if (block[key]) unsupported.add(key);
      }
    }
    const position=()=>{
      const sectionPath=headings.filter(Boolean);
      return {sectionPath,section:sectionPath.join(' / ')};
    };
    try {
      flattenBlocks(blocks,(anchor,text,firstCell,headers,cells)=>{
        rows.push({anchor,...position(),text,firstCell,headers,cells});
      },(level,text,anchor)=>{
        headings.splice(level-1);
        headings[level-1]=text;
        rows.push({anchor,...position(),text,heading:true});
      },true,headers=>{
        if (!headers.some(sensitiveHeader)) return true;
        unsupported.add('已跳过含业务字段的文档表格');
        return false;
      });
    } catch (error) { throw error.reason ? error : invalid('文档块缺失或表格结构不完整'); }
    return {revision,rows,unsupported:[...unsupported]};
  }

  async function sheet(node,signal) {
    const {sheets}=await get('/sheets/v3/spreadsheets/'+node.object+'/sheets/query',signal);
    if (!Array.isArray(sheets)) throw invalid('无法读取工作表目录');
    const rows=[],unsupported=new Set();
    for (const tab of sheets) {
      const {sheet_id:key,title,grid_properties:grid}=tab;
      if (!id(key) || unsafe(title)) throw invalid('工作表归属待核实');
      const cols=grid?.column_count, count=grid?.row_count;
      if (tab.resource_type && tab.resource_type!=='sheet' || tab.hidden) { unsupported.add('隐藏或特殊工作表'); continue; }
      if (!Number.isInteger(cols) || !Number.isInteger(count) || cols<1 || count<0) throw invalid('工作表维度不受支持');
      let headers;
      for (let start=1;start<=count;start+=300) {
        const values=[];
        for (let left=1;left<=cols;left+=100) {
          const range=key+'!'+column(left)+start+':'+column(Math.min(cols,left+99))+Math.min(count,start+299);
          const page=await get('/sheets/v2/spreadsheets/'+node.object+'/values/'+encodeURIComponent(range)+
            '?valueRenderOption=FormattedValue&dateTimeRenderOption=FormattedString',signal);
          if (!page.valueRange || page.valueRange.values!=null && !Array.isArray(page.valueRange.values)) throw invalid('工作表行读取不完整');
          for (const [i,row] of (page.valueRange.values || []).entries()) {
            if (Array.isArray(row)) row.forEach((v,j)=>{ (values[i] ??= [])[left-1+j]=v; });
          }
        }
        for (const [offset,row] of values.entries()) {
          if (!Array.isArray(row)) continue;
          const cells=Array.from(row,value=>cell(value,unsupported));
          if (!cells.some(Boolean)) continue;
          if (!headers) {
            checkTable(node.title+' '+title,cells);
            const hasValues=cells.some(v=>/[\d,]+\s*元/.test(v));
            headers=hasValues?[]:cells;
            if (hasValues) rows.push(tableRow(title,headers,cells,{sheet:key,range:'A'+(start+offset)}));
            else rows.push({section:title,text:headers.join('；'),query:{sheet:key,range:'A'+(start+offset)},heading:true});
          } else rows.push(tableRow(title,headers,cells,{sheet:key,range:'A'+(start+offset)}));
        }
      }
    }
    return {rows,unsupported:[...unsupported]};
  }

  async function bitable(node,signal,scope) {
    const path='/bitable/v1/apps/'+node.object+'/tables';
    const tables=await pages(path,{page_size:100},signal);
    if (tables.some(t=>!id(t.table_id) || scope.excluded.includes(t.table_id) || retiredTables.has(t.table_id) ||
        unsafe(t.name))) throw invalid('多维表格含受限或未知业务表，已隔离');
    const rows=[],unsupported=new Set(),counts=[];
    for (const table of tables) {
      const root=path+'/'+table.table_id;
      const fields=await pages(root+'/fields',{page_size:100},signal);
      if (fields.some(f=>!f.field_name)) throw invalid('多维表格字段不完整');
      checkTable(node.title+' '+table.name,fields.map(f=>f.field_name));
      // 只读当前表返回的展示值，不追踪关联和查找引用，也不执行公式或访问链接。
      const readable=fields.filter(f=>{
        if ([1,2,3,4,5,7,11,15,20,1001,1002,1005].includes(f.type)) return true;
        unsupported.add('未展开的多维表格字段类型 '+Number(f.type));
        return false;
      });
      const names=readable.map(f=>f.field_name);
      const query={table:table.table_id};
      rows.push({section:table.name,text:names.join('；') || table.name,query,heading:true});
      if (!names.length) continue;
      const records=await pages(root+'/records',{page_size:500,field_names:JSON.stringify(names)},signal);
      counts.push({name:table.name,records:records.length});
      for (const item of records) {
        if (!id(item.record_id) || !item.fields) throw invalid('多维表格记录不完整');
        const cells=readable.map(f=>fieldText(item.fields[f.field_name],f.type,unsupported));
        if (cells.some(Boolean)) rows.push(tableRow(table.name,names,cells,{...query,record:item.record_id}));
      }
    }
    return {rows,unsupported:[...unsupported],counts};
  }

  async function read(node,prior,signal,scope) {
    switch(node.type) {
      case 'docx': return docx(node,prior,signal);
      case 'sheet': return sheet(node,signal);
      case 'bitable': return bitable(node,signal,scope);
      default: throw invalid('暂不支持该类型');
    }
  }
  return {discover,read};
}

function column(n) {
  let value='';
  for (;n>0;n=Math.floor((n-1)/26)) value=String.fromCharCode(65+(n-1)%26)+value;
  return value;
}

function fieldText(value,type,unsupported) {
  if (value==null) return '';
  if (Array.isArray(value)) return value.map(v=>fieldText(v,type,unsupported)).join(type===1?'':' ');
  if (type===11) return typeof value.name==='string'?value.name:'';
  if ([5,1001,1002].includes(type) && /^\d{13}$/.test(value))
    return new Date(Number(value)+8*3600000).toISOString().slice(0,10);
  if (type===20 && typeof value==='object' && 'value' in value)
    return fieldText(value.value,value.type,unsupported);
  if (type===15 && typeof value==='object') return [value.text,value.link].filter(s=>typeof s==='string').join(' ');
  if ([3,4].includes(type) && typeof value.name==='string') return value.name;
  return cell(value,unsupported);
}

function cell(value,unsupported) {
  if (value==null) return '';
  if (Array.isArray(value)) return value.map(v=>cell(v,unsupported)).join(' ');
  if (typeof value!=='object') return String(value);
  if (typeof value.text==='string') return value.text;
  unsupported.add('非文本单元格');
  return '';
}

function tableRow(section,headers,cells,query) {
  const text=cells.map((value,i)=>value && (headers[i] || '第'+(i+1)+'列')+'：'+value).filter(Boolean).join('；');
  return {section,headers,cells,firstCell:cells[0],text,query};
}
