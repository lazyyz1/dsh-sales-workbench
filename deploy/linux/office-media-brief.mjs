// Opt-in per authenticated workspace. The host owns the session and the HTTP
// transport. Neither the model nor the tool receives a cookie, token or user ID.
const actions = new Set(['handoff.submit', 'handoff.accept', 'cut.upload', 'review.approve', 'publish.execute']);
const count = n => Number.isSafeInteger(n) && n >= 0;
const denied = () => { throw new Error('暂时无法核对新媒体权限或摘要，请重新进入工作台'); };

function safeBrief(value) {
  const { schemaVersion, asOf, scope, status, videoCount, taskCount, entry, items } = value;
  if (schemaVersion !== 1 || typeof asOf !== 'string' || new Date(asOf).toISOString() !== asOf ||
      scope !== 'self' || !['ok','unassigned'].includes(status) || entry !== '/media' ||
      !count(videoCount) || !count(taskCount) || !Array.isArray(items) ||
      items.length > Math.min(videoCount,20) || (status === 'unassigned' && (videoCount || taskCount))) denied();
  const rows = items.map(({ videoId, version, totalPlays, tasks }) => {
    if (typeof videoId !== 'string' || !/^[A-Z0-9_-]{1,80}$/.test(videoId) || !count(version) ||
        !(totalPlays === null || count(totalPlays)) || !Array.isArray(tasks) ||
        tasks.length > actions.size || !tasks.every(a => actions.has(a))) denied();
    return { videoId, version, totalPlays, tasks };
  });
  return { schemaVersion, asOf, scope, status, videoCount, taskCount, entry, items:rows };
}

// bindingFor returns a stable, host-only binding for the current conversation.
// revalidate must check the live office session and media grant, including its epoch.
export function registerMediaBrief({ tools, defineTool, enabled, bindingFor }) {
  if (enabled?.() !== true) return;
  const binding = agent => agent && enabled() === true && bindingFor(agent, agent.session);
  const tool = defineTool({
    name:'get_my_media_brief', description:'只读查询本人有权查看的作品摘要和当前待办。无参数。',
    parameters:{}, timeoutMs:8000,
    output:{
      schema:{type:'object',additionalProperties:false,properties:{data:{type:'string',required:true}}},
      render:(_,result)=>[{type:'text',text:result.data}],
    },
    presentCall:()=>({card:'generic',title:'新媒体摘要'}),
    async execute(args, exec) {
      try {
        if (!args || Object.keys(args).length) denied();
        const current = binding(exec.agent);
        const valid = async () => current && (await current.revalidate()) === true &&
          current === binding(exec.agent) && !exec.signal?.aborted;
        if (!await valid()) denied();
        const response = await current.read('/media/api/v1/workbench/brief', {
          method:'GET', cache:'no-store', redirect:'error', signal:exec.signal,
        });
        if (response.status !== 200) denied();
        const data = JSON.stringify(safeBrief(await response.json()));
        if (!await valid()) denied();
        return {data};
      } catch { denied(); }
    },
  });
  return tools.register(tool, {when:({agent})=>Boolean(binding(agent))});
}
