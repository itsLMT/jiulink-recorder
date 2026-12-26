/** 主界面入口 */
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const host = document.getElementById('root');
if (!host) throw new Error('index.html 里找不到 #root');
createRoot(host).render(<App />);
