
// Deterministic hourly bars bot: EMA(5)/EMA(15) trend filter plus 24-bar momentum rank.
// Long only, at most 1800 bps weight per symbol, exits on trend flip, +28% take-profit,
// 10% stop. Warmup bars only seed indicators. No clock/random.
// Revision: skip a fresh cross when the last bar already jumped over 8% (chasing a
// vertical bar pays the spread and the reversal); wait for the next cross instead.
import { BPS, runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';
const FAST=5,SLOW=15;
interface S{closes:number[];fast:number|null;slow:number|null;gap:number|null;now:number|null}
const series=new Map<string,S>();
function ema(prev:number|null,closes:number[],span:number,c:number):number|null{
 if(prev!==null)return prev+(2/(span+1))*(c-prev);
 if(closes.length===span)return closes.reduce((a,x)=>a+x,0)/span;
 return null;
}
function push(bar:Bar):S{
 let s=series.get(bar.symbol); if(!s){s={closes:[],fast:null,slow:null,gap:null,now:null};series.set(bar.symbol,s);}
 const c=Number(bar.c); s.closes.push(c); if(s.closes.length>200)s.closes.shift();
 s.fast=ema(s.fast,s.closes.slice(-FAST),FAST,c); s.slow=ema(s.slow,s.closes.slice(-SLOW),SLOW,c);
 s.gap=s.now; s.now=s.fast!==null&&s.slow!==null?s.fast-s.slow:null; return s;
}
await runBars({onBatch(state,batch){
 const fresh=new Set<string>(); const cross=new Set<string>();
 for(const bar of batch.bars){const s=push(bar);fresh.add(bar.symbol);
   const cl=s.closes, jump=cl.length>1?Math.abs(cl[cl.length-1]/cl[cl.length-2]-1):0;
   if(s.gap!==null&&s.now!==null&&bar.v!=='0'&&s.now>0&&s.gap<=0&&jump<=0.08)cross.add(bar.symbol);}
 if(state.warmingUp)return [];
 const {caps,fees}=state.hello; const sells:SellInput[]=[]; const entries:string[]=[];
 for(const {symbol} of state.hello.symbols){
   if(!fresh.has(symbol))continue; const held=state.positions.get(symbol); const s=series.get(symbol)!;
   if(held){
     const val=state.value(symbol,held.qty);
     if((s.now!==null&&s.now<0)||Number(val)>=Number(held.cost)*1.28||Number(val)<=Number(held.cost)*0.9)
       sells.push({side:'sell',symbol,qty:held.qty,max_slippage_bps:100});
   } else if(cross.has(symbol)) {
     const cl=s.closes; const mom=cl.length>24?cl[cl.length-1]/cl[cl.length-25]-1:0;
     if(mom>-0.02)entries.push(symbol);
   }
 }
 const orders:(SellInput|BuyInput)[]=sells.slice(0,caps.max_orders_per_bar);
 const slots=Math.min(state.hello.symbols.length,caps.max_open_positions);
 const byWeight=(BigInt(1800)*state.equity)/BPS; const stake=state.equity/BigInt(Math.max(1,slots));
 // sells decided this bar free their slots for entries in the same bar
 let room=slots-state.positions.size+sells.length; let cash=state.cash;
 for(const symbol of entries){
   if(room<=0||orders.length>=caps.max_orders_per_bar)break;
   let slice=stake<byWeight?stake:byWeight; if(cash<slice)slice=cash;
   if(slice===0n||slice<BigInt(fees.min_notional_quote_units))break;
   orders.push({side:'buy',symbol,notional_quote_units:slice,max_slippage_bps:100});
   cash-=slice; room--;
 }
 return orders;
}});
