export const SCENE_KEYS = Object.freeze(['icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls']);
export const METHOD_CLASSES = Object.freeze(['opening_question','pain_discovery','value_reframe','soft_invite','objection_empathy','pitfall_caution']);
export const AUTO_PUBLISH_METHOD_WHITELIST = new Set(METHOD_CLASSES.slice(0,5));
export const STYLE_TAGS = Object.freeze(['温暖破冰型','专业顾问型','算账拆解型','权威救场型','轻推邀约型','避坑警示']);
export const OBJECTION_TAGS = Object.freeze(['price','distance','time','hesitation','trust','effect','decision_maker']);
export const TARGET_GRADES = Object.freeze(['all','S','A','B','C']);
export const EXCLUDE_WHEN_TAGS = Object.freeze(['dnd','no_call','explicit_reject','price_unverified','non_target','custom_high_ticket']);
export const PITFALL_TEXT_MAP = Object.freeze({
  NO_UNOFFICIAL_DISCOUNT:'不得承诺未经官方核准的折扣。',
  NO_UNOFFICIAL_GIFT:'不得擅自赠送课程、服务或其他权益。',
  NO_OUTCOME_GUARANTEE:'不得承诺招生、学习效果或收益。',
  NO_PRESSURE_ON_REJECT:'尊重明确拒绝，不施压或反复催促。',
  VERIFY_DECISION_MAKER:'先核实决策人及参与人的意愿。',
  NO_EARLY_QUOTING:'先确认需求和适用条件，不主动提前报价。'
});
export const PITFALL_CODES = Object.freeze(Object.keys(PITFALL_TEXT_MAP));
