// One place that loads every screen and action.
import { TOOLS, ACTIONS, DASH } from './tools/reg.js';
import { homeFor } from './tools/t-clients.js';
import './tools/t-business.js';
import './tools/t-team.js';
import './tools/targets.js';
import './tools/t-control.js';
import './tools/t-feeds.js';
import './tools/t-secure.js';
import './tools/t-docs.js';
import './tools/t-visual.js';
import './tools/t-logins.js';
import { EXTRAS } from './tools/extras.js';
// screens only some roles may open (the admin opens everything)
export const TOOL_ROLES = { 'markets/trade': ['head', 'advisor', 'desk', 'ops'], 'admin/weaklink': ['head'], 'admin/coverage': ['head', 'ops'], 'ai/workers': ['head', 'ops'], 'ai/automations': ['head', 'ops'], 'incentives/engine': ['head', 'accounts'], 'incentives/replay': ['head', 'accounts'], 'incentives/network': ['head', 'accounts'], 'kra/costs': ['accounts'], 'kra/targets': ['head', 'accounts', 'hr'], 'incentives/employee': ['head', 'accounts'], 'kra/pv': ['head', 'accounts'], 'engage/send': ['head', 'ops'], 'equity/sharing': ['head', 'accounts'], 'finance/trail': ['accounts'], 'finance/roi': ['accounts'], 'ops/kyc': ['ops', 'head', 'support'], 'people/logins': [], 'crm/applogins': ['head', 'ops'] };
export const toolAllowed = (user, key) => user.role === 'admin' || !TOOL_ROLES[key] || TOOL_ROLES[key].includes(user.role);
export { TOOLS, ACTIONS, DASH, homeFor, EXTRAS };
