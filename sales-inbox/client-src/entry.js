(() => {
const browserSalesFetch = (...args) => fetch(...args);
const bundle = {
  id: 'dsh-sales-inbox',
  factory(require, options) {
    const teamMode = options?.team === true;
    // Pinned for this document's lifetime. A roster edit must not remount a live form.
    const v10Ui = window.document?.documentElement?.dataset?.officeUi === 'v10';
    const officeSalesFrame = teamMode && window[Symbol.for('dsh-sales-inbox.web-frame')];
    const fetch = officeSalesFrame?.fetch ?? browserSalesFetch;
    const teamApi = '/sales/team-api/';
    function checkSession(response) {
      if (teamMode && response.status === 401) options.onSessionExpired();
      if (teamMode && response.status === 409) void response.clone().json().then(data => {
        if (data.code === 'WECOM_BINDING_REQUIRED') window.dispatchEvent(new Event('sales-binding-required'));
      }, () => undefined);
    }
    const { createElement: h, Fragment, useEffect, useLayoutEffect = useEffect, useRef, useState } = require('react');
    const mine = 'sales-mine';
