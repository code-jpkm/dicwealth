// Roles, module access and data scope.
export const ROLES = {
  admin: { label: 'Admin', scope: 'all', reveal: true },
  head: { label: 'Team head', scope: 'team' },
  advisor: { label: 'Relationship manager', scope: 'own' },
  desk: { label: 'Reactivation desk', scope: 'own' },
  ops: { label: 'Operations', scope: 'all' },
  support: { label: 'Support desk', scope: 'all' },
  accounts: { label: 'Accounts', scope: 'all' },
  hr: { label: 'HR', scope: 'all' },
  associate: { label: 'Associate (RA)', scope: 'own' },
};
export const JOBS = ['equity advisor', 'mutual fund advisor', 'reactivation desk', 'operations', 'support', 'accounts', 'hr', 'team head', 'admin', 'other'];
// Modules: letter -> { label, group, roles allowed (empty = everyone signed in) }
export const MODULES = {
  home: { label: 'Home', group: 'top' },
  centre: { label: 'Centre', group: 'top', letter: 'O', title: 'Team relationship centre' },
  crm: { label: 'Clients', group: 'top', letter: 'B', title: 'CRM' },
  engage: { label: 'Engage', group: 'top', letter: 'C', title: 'Engagement autopilot', roles: ['admin', 'head', 'ops', 'support', 'advisor', 'desk'] },
  desk: { label: 'Desk', group: 'top', letter: 'D', title: 'Client service desk' },
  markets: { label: 'Markets', group: 'top', letter: 'U', title: 'Markets, news and the dealing desk' },
  ops: { label: 'Operations', group: 'business', letter: 'F', title: 'Operations', roles: ['admin', 'head', 'ops', 'support', 'advisor'] },
  mf: { label: 'Mutual funds', group: 'business', letter: 'G', title: 'Mutual fund intelligence', roles: ['admin', 'head', 'ops', 'advisor', 'accounts', 'associate'] },
  equity: { label: 'Equity', group: 'business', letter: 'H', title: 'Equity broking intelligence', roles: ['admin', 'head', 'ops', 'advisor', 'desk', 'accounts'] },
  catalogue: { label: 'Products', group: 'business', letter: 'I', title: 'Product catalogue' },
  goals: { label: 'Goals', group: 'business', letter: 'R', title: 'Goal planning' },
  finance: { label: 'Finance', group: 'business', letter: 'P', title: 'Finance', roles: ['admin', 'accounts'] },
  incentives: { label: 'Incentives', group: 'team', letter: 'J', title: 'Incentives and payouts' },
  kra: { label: 'KRA', group: 'team', letter: 'K', title: 'KRA and performance' },
  people: { label: 'People', group: 'team', letter: 'L', title: 'HRMS' },
  work: { label: 'Work', group: 'team', letter: 'M', title: 'Work management' },
  field: { label: 'Field', group: 'team', letter: 'N', title: 'Field tracking', roles: ['admin', 'head', 'hr', 'advisor', 'desk'] },
  data: { label: 'Data', group: 'control', letter: 'A', title: 'Data foundation', roles: ['admin', 'ops', 'accounts'] },
  ai: { label: 'AI', group: 'control', letter: 'Q', title: 'AI layer' },
  security: { label: 'Security', group: 'control', letter: 'S', title: 'Security and compliance', roles: ['admin'] },
  admin: { label: 'Library', group: 'control', letter: 'T', title: 'Procedures, learning, credential and OTP desk' },
  settings: { label: 'Settings', group: 'control', roles: ['admin'] },
};
export const NAV_GROUPS = [['top', 'Everyday'], ['business', 'Business'], ['team', 'Team'], ['control', 'Control']];
export const canModule = (user, m) => !!user && (user.role === 'admin' || !MODULES[m]?.roles || MODULES[m].roles.includes(user.role));
export const isAdmin = (u) => u?.role === 'admin';
export const canReveal = (u) => !!ROLES[u?.role]?.reveal;
// entity permission: perms = { read:[roles]|'*', write:[roles]|'*', del:[roles] }; admin can do everything
export function can(user, ent, action) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (ent?.module && !canModule(user, ent.module)) return false; // a module a role cannot open stays closed through every door
  const p = ent?.perms?.[action] ?? (action === 'del' ? [] : '*');
  return p === '*' || p.includes(user.role);
}
