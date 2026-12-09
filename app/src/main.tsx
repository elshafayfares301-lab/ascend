import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './style.css';

type Painter = (title: string, detail?: string) => void;
const paint = (window as unknown as { __paintFatal?: Painter }).__paintFatal;

/** Nothing renders as a blank page: any React crash is painted over the screen with its stack. */
class Guard extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
    constructor(props: { children: React.ReactNode }) {
        super(props);
        this.state = { failed: false };
    }
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch(err: Error, info: React.ErrorInfo) {
        if (paint) paint('حصل خطأ في التطبيق', String(err && err.stack || err) + '\n\n' + (info && info.componentStack ? info.componentStack : ''));
    }
    render() {
        return this.state.failed ? null : this.props.children;
    }
}

const el = document.getElementById('root');
if (el) {
    createRoot(el).render(
        <React.StrictMode>
            <Guard>
                <App />
            </Guard>
        </React.StrictMode>
    );
    (window as unknown as { __mounted?: boolean }).__mounted = true;
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => { /* offline caching unavailable */ });
    });
}
