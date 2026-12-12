import '../assets/styles/theme.css';
import { mount } from 'svelte';
import { setSessionStore } from '../lib/services/store';
import { webStore } from './webStore';
import App from './App.svelte';

// Must run before anything fetches.
setSessionStore(webStore(window.sessionStorage));

const app = mount(App, { target: document.getElementById('app')! });

export default app;
