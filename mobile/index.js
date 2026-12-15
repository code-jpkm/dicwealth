import { registerRootComponent } from 'expo';
import './trail'; // the background task must be defined when the app starts, also when Android wakes it without a screen
import App from './App';

registerRootComponent(App);
