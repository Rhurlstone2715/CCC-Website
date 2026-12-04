import {TIERS} from './loyalty-tiers.js';
export const loyaltyItems=TIERS.filter(t=>t.discountPercent).map(t=>({name:`CCC ${t.name} Rewards ${t.discountPercent}%`,tier:t.name,percent:t.discountPercent}));
export function rowRewardPercent(description:string){return loyaltyItems.find(t=>new RegExp(`^${t.tier}\\b|\\(${t.percent}%\\)`,'i').test(description))?.percent;}
