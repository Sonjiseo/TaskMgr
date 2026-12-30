import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import './style.css';
import { createRoot } from 'react-dom/client';
import { isQuick } from './lib/api';
import { App } from './ui/App';
import { QuickAdd } from './ui/QuickAdd';

createRoot(document.getElementById('root')!).render(isQuick ? <QuickAdd /> : <App />);
