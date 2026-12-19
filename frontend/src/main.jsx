import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import TrayPopover from './components/TrayPopover';
import './index.css';

const isTrayView = new URLSearchParams(window.location.search).get('view') === 'tray';
if (isTrayView) {
  document.documentElement.classList.add('dark');
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {isTrayView ? <TrayPopover /> : <App />}
  </React.StrictMode>
);
