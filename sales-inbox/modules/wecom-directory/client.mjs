import { createWeComContactApi } from '../../wecom-contact-api.mjs';

// The customer-contact credential lists work accounts. Profiles can require
// the application credential. No customer data or login decisions here.
export function createDirectoryClient(config, options) {
  const contacts = createWeComContactApi(config, options);
  const profiles = config.agentSecret
    ? createWeComContactApi({ ...config, secret: config.agentSecret }, options) : contacts;
  return {
    async list() {
      const result = await contacts.get('/externalcontact/get_follow_user_list');
      if (!Array.isArray(result.follow_user) ||
          result.follow_user.some(id => typeof id !== 'string' || !/^[\w.@-]{1,128}$/.test(id)))
        throw new Error('企微工作号列表无效');
      return [...new Set(result.follow_user)];
    },
    async member(userid) {
      try {
        const row = await profiles.get('/user/get', { userid });
        if (row.userid !== userid) return { errcode: null };
        const { errcode, status, name, alias } = row;
        return { errcode, status, name, alias };
      } catch (error) {
        return { errcode: Number.isInteger(error.code) ? error.code : null };
      }
    },
  };
}
