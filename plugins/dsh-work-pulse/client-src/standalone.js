window[Symbol.for('dsh-work-pulse.standalone-view')] = factory => {
  const { WorkPulseApp } = factory(() => window.React, { standalone: true });
  window.ReactDOM.createRoot(document.getElementById('wp-app')).render(window.React.createElement(WorkPulseApp));
};
