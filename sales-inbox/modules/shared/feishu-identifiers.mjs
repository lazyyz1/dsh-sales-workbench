export const validOpenId = value => typeof value === 'string' && /^ou_[A-Za-z0-9_-]{1,125}$/.test(value);
export const validMessageId = value => typeof value === 'string' && /^om_[A-Za-z0-9_-]{1,125}$/.test(value);
