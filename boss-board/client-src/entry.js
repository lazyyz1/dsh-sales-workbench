(() => {
const bundle = {
  id: 'dsh-boss-board',
  factory(require, options) {
    const standaloneMode = options?.standalone === true;
    const { createElement: h, Component, Fragment, useEffect, useMemo, useRef, useState } = require('react');
    const panelId = 'boss-board';
