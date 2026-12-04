/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { 
  ShoppingBag, ClipboardList, Settings, Search, Trash2, Edit2, 
  Plus, CheckCircle2, FileSpreadsheet, Printer, Download, Sparkles, 
  Lock, Unlock, LogIn, LogOut, ArrowLeft, RefreshCw, Calendar, 
  User, CreditCard, ChevronRight, ChevronDown, ShoppingCart, Percent, Heart, AlertTriangle,
  Copy, ExternalLink, Share2, Check, Cloud, Database, ShieldCheck, Image as ImageIcon, X, ZoomIn
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { saveToCloud, subscribeToCloud, forceRefreshFromCloud, loadFromCloud, getCloudStatus } from '../firebaseService';
import { syncPedidoEmpleadoToSupabase, deletePedidoEmpleadoFromSupabase, backfillPedidosEmpleadosOrdersTable } from '../services/supabaseSyncService';
import { CLOUD_SEED_PRODUCTS, CLOUD_SEED_ORDERS } from '../data/pedidosCatalogSeed';
import { AppUser } from '../types';

const CLOUD_SEED_ORDER_IDS = new Set(CLOUD_SEED_ORDERS.map(o => String(o.id)));

// Safe LocalStorage proxy to prevent SecurityErrors in sandboxed environments
const safeLocalStorage = {
  getItem: (key: string): string | null => {
    try {
      return window.localStorage ? window.localStorage.getItem(key) : null;
    } catch (e) {
      console.warn(`[Storage] localStorage is unavailable (key: ${key}):`, e);
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(key, value);
      }
    } catch (e) {
      console.warn(`[Storage] localStorage set failed (key: ${key}):`, e);
    }
  },
  removeItem: (key: string): void => {
    try {
      if (window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch (e) {
      console.warn(`[Storage] localStorage remove failed (key: ${key}):`, e);
    }
  }
};

const localStorage = safeLocalStorage;

// Interfaces mapping the exact schema from employee order app
interface CartItem {
  id: number;
  code?: string;
  ean?: string;
  name: string;
  price: number; // base price without IVA
  category?: string;
  image?: string;
  qty: number;
}

interface Product {
  id: number;
  code: string;
  ean?: string;
  name: string;
  price: number; // base price without IVA
  category?: string;
  image?: string;
  active: boolean;
}

interface Order {
  id: string;
  date: string;
  cedula: string;
  employee: string;
  items: CartItem[];
  subtotal: number;
  iva: number;
  total: number;
  _pendingSync?: boolean;
}

interface AccessConfig {
  open: boolean;
  openDate: string;
  closeDate: string;
  msg: string;
  pass: string; // admin pass (default "admin123")
}

const DEFAULT_CONFIG: AccessConfig = {
  open: true,
  openDate: '',
  closeDate: '',
  msg: '¡Pedidos disponibles! Ingresa tu nombre para continuar.',
  pass: 'admin123'
};

const safeFormatLocalDateTime = (dateStr: string) => {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) {
    const match = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{1,2}):(\d{1,2}))?/);
    if (match) {
      const [, day, month, year, hours = '0', minutes = '0', seconds = '0'] = match;
      const parsedD = new Date(Number(year), Number(month) - 1, Number(day), Number(hours), Number(minutes), Number(seconds));
      if (!isNaN(parsedD.getTime())) {
        return parsedD.toLocaleString('es-CO');
      }
    }
    return dateStr;
  }
  return d.toLocaleString('es-CO');
};

const extractLpOrderTimestamp = (id: any): number => {
  const m = String(id || '').match(/^LP-(\d{12,15})(?:-|$)/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 1500000000000) return n;
  }
  return 0;
};

const extractOrderDateParts = (dateStr: any): { cleanDate: string; monthKey: string } => {
  if (typeof dateStr !== 'string' || !dateStr.trim()) {
    return { cleanDate: '', monthKey: 'N/A' };
  }
  const cleanDate = dateStr.trim().split(/[\s,]+/)[0].replace(/,+$/, '');
  const parts = cleanDate.split('/');
  if (parts.length >= 3) {
    const month = parts[1].padStart(2, '0');
    const year = parts[2].replace(/\D/g, '');
    if (year.length === 4) {
      return { cleanDate, monthKey: `${year}-${month}` };
    }
  }
  return { cleanDate, monthKey: 'N/A' };
};

const safeGetTime = (dateStr: any): number => {
  if (!dateStr) return 0;
  if (typeof dateStr === 'string') {
    const trimmed = dateStr.trim();
    // Parse es-CO / DD/MM/YYYY format first so day <= 12 never flips to US MM/DD/YYYY
    const coMatch = trimmed.match(
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?)?/i
    );
    if (coMatch) {
      const [, dayStr, monthStr, yearStr, hourStr, minStr, secStr, ampmRaw] = coMatch;
      let hours = hourStr ? Number(hourStr) : 0;
      const minutes = minStr ? Number(minStr) : 0;
      const seconds = secStr ? Number(secStr) : 0;
      if (ampmRaw) {
        const ampmNorm = ampmRaw.replace(/[\s.\u00a0]/g, '').toLowerCase();
        if (ampmNorm === 'pm' && hours < 12) hours += 12;
        if (ampmNorm === 'am' && hours === 12) hours = 0;
      }
      const parsedD = new Date(Number(yearStr), Number(monthStr) - 1, Number(dayStr), hours, minutes, seconds);
      if (!isNaN(parsedD.getTime())) return parsedD.getTime();
    }
  }
  const d = new Date(dateStr);
  if (!isNaN(d.getTime())) return d.getTime();
  return 0;
};

const getOrderSortTimestamp = (o: Partial<Order> | null | undefined): number => {
  if (!o) return 0;
  return Math.max(safeGetTime(o.date), extractLpOrderTimestamp(o.id));
};

const computeEan13CheckDigit = (digits12: string): string => {
  const padded = digits12.replace(/\D/g, '').slice(0, 12).padStart(12, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const num = Number(padded[i]) || 0;
    sum += i % 2 === 0 ? num : num * 3;
  }
  const mod = sum % 10;
  return String(mod === 0 ? 0 : 10 - mod);
};

const buildStandardEan13 = (id: any, code?: string): string => {
  const idDigits = String(id ?? '').replace(/\D/g, '');
  if (idDigits.length > 0 && idDigits.length <= 5) {
    return `77010088${idDigits.padStart(5, '0')}`;
  }
  const sourceDigits = idDigits || String(code ?? '').replace(/\D/g, '') || '1';
  const body9 = sourceDigits.slice(-9).padStart(9, '0');
  const base12 = `770${body9}`;
  return `${base12}${computeEan13CheckDigit(base12)}`;
};

const resolveDisplayEan = (
  item: { id?: any; code?: string; ean?: string } | null | undefined,
  catalogProducts: Product[] = []
): string => {
  if (!item) return '7701008800000';
  const ownEan = String(item.ean || '').trim();
  if (ownEan) return ownEan;
  const matched = catalogProducts.find(p => {
    if (!p) return false;
    if (item.id !== undefined && p.id === item.id) return true;
    if (item.code && p.code && String(p.code).trim().toUpperCase() === String(item.code).trim().toUpperCase()) return true;
    return false;
  });
  const catalogEan = String(matched?.ean || '').trim();
  if (catalogEan) return catalogEan;
  return buildStandardEan13(item.id, item.code);
};

const parseOrderDateDayMonthYear = (dateStr: string): { day: string; month: string; year: string } => {
  if (typeof dateStr === 'string' && dateStr.trim()) {
    const coMatch = dateStr.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (coMatch) {
      return {
        day: coMatch[1].padStart(2, '0'),
        month: coMatch[2].padStart(2, '0'),
        year: coMatch[3]
      };
    }
    const isoMatch = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) {
      return {
        day: isoMatch[3],
        month: isoMatch[2],
        year: isoMatch[1]
      };
    }
  }
  const ts = safeGetTime(dateStr);
  if (ts > 0) {
    const d = new Date(ts);
    return {
      day: String(d.getDate()).padStart(2, '0'),
      month: String(d.getMonth() + 1).padStart(2, '0'),
      year: String(d.getFullYear())
    };
  }
  return { day: '--', month: '--', year: '----' };
};

function numeroALetras(num: number): string {
  const Unidades = (n: number): string => {
    switch (n) {
      case 1: return 'UN';
      case 2: return 'DOS';
      case 3: return 'TRES';
      case 4: return 'CUATRO';
      case 5: return 'CINCO';
      case 6: return 'SEIS';
      case 7: return 'SIETE';
      case 8: return 'OCHO';
      case 9: return 'NUEVE';
      default: return '';
    }
  };

  const Decenas = (n: number): string => {
    if (n < 10) return Unidades(n);
    if (n === 10) return 'DIEZ';
    if (n === 11) return 'ONCE';
    if (n === 12) return 'DOCE';
    if (n === 13) return 'TRECE';
    if (n === 14) return 'CATORCE';
    if (n === 15) return 'QUINCE';
    if (n < 20) return 'DIECI' + Unidades(n - 10);
    if (n === 20) return 'VEINTE';
    if (n < 30) return 'VEINTI' + Unidades(n - 20);
    if (n === 30) return 'TREINTA';
    if (n === 40) return 'CUARENTA';
    if (n === 50) return 'CINCUENTA';
    if (n === 60) return 'SESENTA';
    if (n === 70) return 'SETENTA';
    if (n === 80) return 'OCHENTA';
    if (n === 90) return 'NOVENTA';
    
    return Decenas(Math.floor(n / 10) * 10) + ' Y ' + Unidades(n % 10);
  };

  const Centenas = (n: number): string => {
    if (n < 100) return Decenas(n);
    if (n === 100) return 'CIEN';
    if (n < 200) return 'CIENTO ' + Decenas(n - 100);
    if (n === 550) return 'QUINIENTOS'; // safe check
    
    const c = Math.floor(n / 100);
    const suffix = (c === 5 ? 'QUINIENTOS' : c === 7 ? 'SETECIENTOS' : c === 9 ? 'NOVECIENTOS' : Unidades(c) + 'CIENTOS');
    return suffix + (n % 100 > 0 ? ' ' + Decenas(n % 100) : '');
  };

  const Miles = (n: number): string => {
    const divisor = 1000;
    const c = Math.floor(n / divisor);
    const resto = n % divisor;
    let letras = '';

    if (c > 0) {
      if (c === 1) {
        letras = 'MIL';
      } else {
        letras = Centenas(c) + ' MIL';
      }
    }

    if (resto > 0) {
      letras += (letras ? ' ' : '') + Centenas(resto);
    }
    return letras;
  };

  const Millones = (n: number): string => {
    const divisor = 1000000;
    const c = Math.floor(n / divisor);
    const resto = n % divisor;
    let letras = '';

    if (c > 0) {
      if (c === 1) {
        letras = 'UN MILLÓN';
      } else {
        letras = Miles(c) + ' MILLONES';
      }
    }

    if (resto > 0) {
      letras += (letras ? ' ' : '') + Miles(resto);
    }
    return letras;
  };

  const entero = Math.floor(num);
  if (entero === 0) return 'CERO PESOS M/CTE';
  
  const letras = Millones(entero);
  return `${letras} PESOS M/CTE`;
}

const SEED_PRODUCTS: Product[] = [
  { id: 101, code: 'ASE-001', name: 'Detergente Líquido LP 1L', price: 9243, category: 'Aseo', active: true, image: 'https://images.unsplash.com/photo-1581622558663-b2e33377dfb2?auto=format&fit=crop&q=80&w=200' },
  { id: 102, code: 'ASE-002', name: 'Suavizante Primavera 2L', price: 11344, category: 'Aseo', active: true, image: 'https://images.unsplash.com/photo-1607344645866-009c320c5ab8?auto=format&fit=crop&q=80&w=200' },
  { id: 103, code: 'ALM-001', name: 'Arroz Premium LP 5kg', price: 18487, category: 'Granos', active: true, image: 'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&q=80&w=200' },
  { id: 104, code: 'ALM-002', name: 'Lentejas Selección 1kg', price: 5462, category: 'Granos', active: true, image: 'https://images.unsplash.com/photo-1547053833-23344b16b6a4?auto=format&fit=crop&q=80&w=200' },
  { id: 105, code: 'LAC-001', name: 'Queso Doble Crema LP 500g', price: 10924, category: 'Lácteos', active: true, image: 'https://images.unsplash.com/photo-1486887396153-fa416525c108?auto=format&fit=crop&q=80&w=200' },
  { id: 106, code: 'LAC-002', name: 'Leche Entera LP Sixpack', price: 18487, category: 'Lácteos', active: true, image: 'https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&q=80&w=200' },
  { id: 107, code: 'CAF-001', name: 'Café Excelso Molido 500g', price: 12605, category: 'Cafetería', active: true, image: 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&q=80&w=200' },
  { id: 108, code: 'SAL-001', name: 'Salsa de Tomate LP 400g', price: 3781, category: 'Salsas', active: true, image: 'https://images.unsplash.com/photo-1528448868065-b56befc9b3b1?auto=format&fit=crop&q=80&w=200' },
];

const ORDERED_CATALOG_CATEGORIES = [
  'Detergentes',
  'Jabones',
  'Limpiapisos',
  'Suavizantes y Ropa',
  'Ambientadores y Citronela',
  'Desmanchadores y Multiusos',
  'Pastillas Sanitarias',
];

const resolveCatalogCategory = (p: Partial<Product> | null | undefined): string => {
  if (!p) return 'Otros';
  const rawCat = String(p.category || '').trim();
  const normCat = rawCat.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const normName = String(p.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const isGenericCat =
    !normCat ||
    normCat === 'liquido' ||
    normCat === 'liquidos' ||
    normCat === 'solido' ||
    normCat === 'solidos' ||
    normCat === 'general' ||
    normCat === 'aseo';

  if (!isGenericCat) {
    if (normCat === 'detergente' || normCat === 'detergentes') return 'Detergentes';
    if (normCat === 'jabon' || normCat === 'jabones') return 'Jabones';
    if (normCat === 'limpiapisos' || normCat === 'limpia pisos') return 'Limpiapisos';
    if (normCat === 'suavizante' || normCat === 'suavizantes' || normCat === 'suavizantes y ropa') return 'Suavizantes y Ropa';
    if (normCat === 'ambientador' || normCat === 'ambientadores' || normCat === 'ambientadores y citronela') return 'Ambientadores y Citronela';
    if (normCat === 'desmanchador' || normCat === 'desmanchadores' || normCat === 'desmanchadores y multiusos') return 'Desmanchadores y Multiusos';
    if (normCat === 'pastillas sanitarias' || normCat === 'sanitarios') return 'Pastillas Sanitarias';
    return rawCat;
  }

  if (/\bdet\b|detergente/.test(normName)) return 'Detergentes';
  if (/limpia\s*pisos|limpiapisos/.test(normName)) return 'Limpiapisos';
  if (/jabon|lavaloza/.test(normName)) return 'Jabones';
  if (/suavizante|pre\s*planchado|planchado/.test(normName)) return 'Suavizantes y Ropa';
  if (/ambientador|citronela/.test(normName)) return 'Ambientadores y Citronela';
  if (/desmanchador|arranca\s*grasa|desengrasante|limpia\s*vidrios|lustrador|multiusos/.test(normName)) return 'Desmanchadores y Multiusos';
  if (/pasta\s*desinf|sanit/.test(normName)) return 'Pastillas Sanitarias';

  return rawCat ? rawCat.charAt(0).toUpperCase() + rawCat.slice(1).toLowerCase() : 'Otros';
};

const sortCategoryNames = (cats: string[]): string[] => {
  return [...cats].sort((a, b) => {
    const idxA = ORDERED_CATALOG_CATEGORIES.indexOf(a);
    const idxB = ORDERED_CATALOG_CATEGORIES.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b, 'es');
  });
};

const getCategoryEmoji = (categoryName: string) => {
  const norm = (categoryName || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (norm === 'todos') return '🗂️';
  if (norm.includes('detergente')) return '🧴';
  if (norm.includes('limpiapisos') || norm.includes('limpia pisos')) return '🧹';
  if (norm.includes('jabon')) return '🧼';
  if (norm.includes('suavizante') || norm.includes('planchado') || norm.includes('ropa')) return '👕';
  if (norm.includes('ambientador') || norm.includes('citronela')) return '🌸';
  if (norm.includes('desmanchador') || norm.includes('multiusos') || norm.includes('vidrio')) return '✨';
  if (norm.includes('pastilla') || norm.includes('sanit') || norm.includes('solido')) return '🟦';
  if (norm.includes('lacteo') || norm.includes('leche') || norm.includes('queso')) return '🥛';
  if (norm.includes('grano') || norm.includes('arroz') || norm.includes('frijol') || norm.includes('lenteja')) return '🌾';
  if (norm.includes('carne') || norm.includes('pollo') || norm.includes('res') || norm.includes('cerdo') || norm.includes('embutido')) return '🥩';
  if (norm.includes('aseo') || norm.includes('limpieza')) return '🧼';
  if (norm.includes('rancho') || norm.includes('despensa') || norm.includes('aceite')) return '🥫';
  if (norm.includes('bebida') || norm.includes('gaseosa') || norm.includes('jugo') || norm.includes('agua')) return '🥤';
  if (norm.includes('licor') || norm.includes('cerveza') || norm.includes('vino')) return '🍷';
  if (norm.includes('dulce') || norm.includes('galleta') || norm.includes('chocolate') || norm.includes('confite')) return '🍬';
  if (norm.includes('pan') || norm.includes('torta')) return '🍞';
  if (norm.includes('desechable')) return '🍽️';
  if (norm.includes('verdura') || norm.includes('fruta')) return '🍎';
  if (norm.includes('cafe') || norm.includes('cafeteria')) return '☕';
  if (norm.includes('salsa')) return '🥫';
  return '📦';
};

export interface PedidosModuleProps {
  currentUser?: AppUser | null;
  hasAdminRights?: boolean;
  isExternalEmployeeLink?: boolean;
}

// Known company employees roster for fast 1-click selection without passwords
export const KNOWN_COMPANY_EMPLOYEES = [
  { name: "Diana Marcela Agudelo Rayo", cedula: "1143871725", cargo: "Coordinadora Logística" },
  { name: "Washington Quiñones", cedula: "87942146", cargo: "Aux coordinador logistico" },
  { name: "Deyci Magali Anacona", cedula: "25638374", cargo: "Auxiliar Logístico" },
  { name: "Juan Carlos Soler", cedula: "1130603488", cargo: "Operaciones & Muelle" },
  { name: "Antonio Calderón", cedula: "9837011", cargo: "Operario de Despachos" },
  { name: "Andrey Hurtado", cedula: "1061538235", cargo: "Operaciones" },
  { name: "Maria Zael Ocoro", cedula: "25328611", cargo: "Planta de Producción" },
  { name: "Jair Alfredo Ramirez", cedula: "94372735", cargo: "Transporte y Entregas" },
  { name: "Luz Yaneire Diaz", cedula: "31308642", cargo: "Planta" },
  { name: "Marta Piamba", cedula: "26524759", cargo: "Aseo & Muelle" },
  { name: "Martha Lucía Yusty", cedula: "31954172", cargo: "Administración & Nómina" },
  { name: "John Sebastian Montenegro", cedula: "1143994326", cargo: "Bodega & Carga" },
  { name: "Marinela Cruel Ortiz", cedula: "59675377", cargo: "Planta" },
  { name: "July Angelica Muñoz Espinosa", cedula: "38641106", cargo: "Servicio al Cliente" },
  { name: "Myriam Gaviria", cedula: "29533242", cargo: "Planta" },
  { name: "Luz Mery Yusty Herrera", cedula: "31837367", cargo: "Administración" },
  { name: "Andrés Felipe Restrepo", cedula: "1073716390", cargo: "Logística" },
  { name: "Luz Adriana Lopez", cedula: "1115063081", cargo: "Planta" },
  { name: "Diana Montagut", cedula: "66982800", cargo: "Ventas" }
];

export default function PedidosModule({
  currentUser,
  hasAdminRights = false,
  isExternalEmployeeLink = false
}: PedidosModuleProps = {}) {
  // Navigation states
  const [activeTab, setActiveTab] = useState<'acceso' | 'catalogo' | 'carrito' | 'confirmacion' | 'adminLogin' | 'admin'>('acceso');

  // Cloud syncing state
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);

  // Cloud & local synchronization with lazy state initializer (pre-seeded with recovered cloud catalog & orders)
  const [products, setProducts] = useState<Product[]>(() => {
    try {
      const localBaseline = window.localStorage ? window.localStorage.getItem('latin_pedidos_local_state') : null;
      if (localBaseline) {
        const parsed = JSON.parse(localBaseline);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.products) && parsed.products.length > 0) {
          return parsed.products;
        }
      }
    } catch (e) {
      console.warn('Error reading local baseline products:', e);
    }
    return CLOUD_SEED_PRODUCTS;
  });

  const [orders, setOrders] = useState<Order[]>(() => {
    try {
      const localBaseline = window.localStorage ? window.localStorage.getItem('latin_pedidos_local_state') : null;
      if (localBaseline) {
        const parsed = JSON.parse(localBaseline);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.orders) && parsed.orders.length > 0) {
          return parsed.orders;
        }
      }
    } catch (e) {
      console.warn('Error reading local baseline orders:', e);
    }
    return CLOUD_SEED_ORDERS;
  });

  const [config, setConfig] = useState<AccessConfig>(() => {
    try {
      const localBaseline = window.localStorage ? window.localStorage.getItem('latin_pedidos_local_state') : null;
      if (localBaseline) {
        const parsed = JSON.parse(localBaseline);
        if (parsed && typeof parsed === 'object' && parsed.config) {
          return { ...DEFAULT_CONFIG, ...parsed.config };
        }
      }
    } catch (e) {}
    return { ...DEFAULT_CONFIG, open: true, pass: '2128' };
  });

  // Cart operations
  const [cart, setCart] = useState<CartItem[]>([]);
  const [employeeName, setEmployeeName] = useState('');
  const [employeeCedula, setEmployeeCedula] = useState('');

  // Search & Filtering
  const [searchTerm, setSearchTerm] = useState('');
  const [filterCat, setFilterCat] = useState('Todos');
  const [isCatDropdownOpen, setIsCatDropdownOpen] = useState(false);
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({});

  // Admin login passcode
  const [adminPassInput, setAdminPassInput] = useState('');
  const [adminError, setAdminError] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);

  // Admin Panel states
  const [adminSubTab, setAdminSubTab] = useState<'config' | 'products' | 'orders' | 'reports'>('products');
  const [reportType, setReportType] = useState<'month' | 'product' | 'employee' | 'detailed'>('month');
  const [repMonthFilter, setRepMonthFilter] = useState('all');
  const [repEmpFilter, setRepEmpFilter] = useState('all');
  const [repProdFilter, setRepProdFilter] = useState('all');
  const [repViewMode, setRepViewMode] = useState<'detailed' | 'summary'>('detailed');
  const [isPrintingReport, setIsPrintingReport] = useState(false);

  // Product CRUD states
  const [pId, setPId] = useState<number | null>(null);
  const [pCode, setPCode] = useState('');
  const [pEan, setPEan] = useState('');
  const [pName, setPName] = useState('');
  const [pPrice, setPPrice] = useState<number>(0);
  const [pCat, setPCat] = useState('');
  const [pImg, setPImg] = useState('');
  const [pActive, setPActive] = useState(true);
  const [localImgFile, setLocalImgFile] = useState<string | null>(null);
  const [adminProductSearch, setAdminProductSearch] = useState('');
  const [adminProductPage, setAdminProductPage] = useState(1);
  const [adminProductItemsPerPage, setAdminProductItemsPerPage] = useState(() => {
    try {
      const saved = localStorage.getItem('admin_product_items_per_page');
      return saved ? Number(saved) : 10;
    } catch {
      return 10;
    }
  });

  // Order edition state
  const [editOrderId, setEditOrderId] = useState<string | null>(null);
  const [lastSubmittedOrder, setLastSubmittedOrder] = useState<Order | null>(null);
  const [orderToPrint, setOrderToPrint] = useState<Order | null>(null);
  const [printChoiceOrder, setPrintChoiceOrder] = useState<Order | null>(null);
  const [isGeneratingPng, setIsGeneratingPng] = useState(false);
  const [zoomProduct, setZoomProduct] = useState<Product | null>(null);
  const [pressedProductId, setPressedProductId] = useState<number | null>(null);

  // Notification messages
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Confirmation modal
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  // Synchronization locks for real-time looping triggers initialized to match custom initial states
  const lastSavedProducts = useRef<string>(JSON.stringify(products));
  const lastSavedOrders = useRef<string>(JSON.stringify(orders));
  const lastSavedConfig = useRef<string>(JSON.stringify(config));
  const cloudOrdersSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const cloudProductsSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const hasBackfilledOrdersRef = useRef<boolean>(false);
  const deletedOrdersRef = useRef<Record<string, string>>((() => {
    try {
      const raw = localStorage.getItem('latin_pedidos_local_state');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.deletedOrders && typeof parsed.deletedOrders === 'object') {
          return parsed.deletedOrders;
        }
      }
    } catch {}
    return {};
  })());
  const deletedProductsRef = useRef<Record<string, string>>((() => {
    try {
      const raw = localStorage.getItem('latin_pedidos_local_state');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.deletedProducts && typeof parsed.deletedProducts === 'object') {
          return parsed.deletedProducts;
        }
      }
    } catch {}
    return {};
  })());

  const IVA_RATE = 0.19;

  // Formatting helper
  const fmt = (val: number) => {
    return new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency: 'COP',
      maximumFractionDigits: 0
    }).format(val);
  };

  // Toast notifier
  const triggerToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  const readLocalPedidosCache = (): { orders: Order[]; deletedOrders: Record<string, string>; hasLocalStorageOrders: boolean } => {
    try {
      const raw = localStorage.getItem('latin_pedidos_local_state');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            orders: Array.isArray(parsed.orders) ? parsed.orders : [],
            deletedOrders: parsed.deletedOrders && typeof parsed.deletedOrders === 'object' ? parsed.deletedOrders : {},
            hasLocalStorageOrders: Array.isArray(parsed.orders)
          };
        }
      }
    } catch {}
    return { orders: [], deletedOrders: {}, hasLocalStorageOrders: false };
  };

  const mergeOrdersWithCloud = (
    cloudOrdersRaw: any[],
    localCandidatesRaw: Order[],
    deletedMap: Record<string, string>,
    canRescueFromLocal: boolean
  ): { mergedSorted: Order[]; rescuedOrders: Order[] } => {
    const byId = new Map<string, Order>();
    const safeCloud = Array.isArray(cloudOrdersRaw) ? cloudOrdersRaw : [];
    for (const o of safeCloud) {
      if (o && o.id && !deletedMap[String(o.id)]) {
        const { _pendingSync, ...clean } = o as Order;
        byId.set(String(clean.id), clean);
      }
    }

    const rescuedOrders: Order[] = [];
    if (canRescueFromLocal && Array.isArray(localCandidatesRaw)) {
      const now = Date.now();
      const FOURTEEN_DAYS_MS = 14 * 86400000;
      for (const localO of localCandidatesRaw) {
        if (!localO || !localO.id) continue;
        const oid = String(localO.id);
        if (deletedMap[oid] || byId.has(oid) || CLOUD_SEED_ORDER_IDS.has(oid)) continue;
        const ts = getOrderSortTimestamp(localO);
        const isRecentLocalOrder = ts > 0 && (now - ts) <= FOURTEEN_DAYS_MS;
        if (localO._pendingSync || isRecentLocalOrder) {
          const { _pendingSync, ...cleanLocal } = localO;
          byId.set(oid, cleanLocal);
          rescuedOrders.push(cleanLocal);
        }
      }
    }

    const mergedSorted = Array.from(byId.values()).sort(
      (a, b) => getOrderSortTimestamp(b) - getOrderSortTimestamp(a)
    );
    return { mergedSorted, rescuedOrders };
  };

  // Manual trigger to pull fresh catalog, orders & config from Supabase while preserving/rescuing un-synced local orders
  const handleManualSyncFromCloud = async (silent: boolean = false) => {
    if (!silent) setIsCloudSyncing(true);
    try {
      const localCache = readLocalPedidosCache();
      const [cloudProds, cloudOrders, cloudConfig, cloudDeleted] = await Promise.all([
        forceRefreshFromCloud('pedidos_empleados_state', 'products'),
        forceRefreshFromCloud('pedidos_empleados_state', 'orders'),
        forceRefreshFromCloud('pedidos_empleados_state', 'config'),
        forceRefreshFromCloud('pedidos_empleados_state', 'deleted_orders')
      ]);

      const mergedDeleted: Record<string, string> = {
        ...localCache.deletedOrders,
        ...deletedOrdersRef.current,
        ...(cloudDeleted && typeof cloudDeleted === 'object' ? cloudDeleted : {})
      };
      deletedOrdersRef.current = mergedDeleted;
      updateLocalCache('deletedOrders', mergedDeleted);

      let updatedCount = 0;
      if (Array.isArray(cloudProds) && cloudProds.length > 0) {
        setProducts(cloudProds);
        updateLocalCache('products', cloudProds);
        lastSavedProducts.current = JSON.stringify(cloudProds);
        updatedCount += cloudProds.length;
      }

      if (Array.isArray(cloudOrders)) {
        const { mergedSorted, rescuedOrders } = mergeOrdersWithCloud(
          cloudOrders,
          localCache.orders,
          mergedDeleted,
          localCache.hasLocalStorageOrders
        );
        setOrders(mergedSorted);
        updateLocalCache('orders', mergedSorted);
        lastSavedOrders.current = JSON.stringify(mergedSorted);
        updatedCount += mergedSorted.length;

        // If this browser held recent non-deleted orders missing from cloud (e.g. from an earlier overwrite), push them back safely!
        if (rescuedOrders.length > 0) {
          const userEmail = currentUser?.email || 'soporteyabi@gmail.com';
          await saveToCloud('pedidos_empleados_state', 'orders', mergedSorted, userEmail, true);
          Promise.all(rescuedOrders.map(o => syncPedidoEmpleadoToSupabase(o))).catch(() => {});
          triggerToast(`Se recuperaron y sincronizaron ${rescuedOrders.length} pedido(s) locales con Supabase`, 'success');
        }

        if (!hasBackfilledOrdersRef.current && mergedSorted.length > 0) {
          hasBackfilledOrdersRef.current = true;
          backfillPedidosEmpleadosOrdersTable(mergedSorted).catch(() => {});
        }
      }

      if (cloudConfig && typeof cloudConfig === 'object') {
        const merged = { ...DEFAULT_CONFIG, ...cloudConfig };
        setConfig(merged);
        updateLocalCache('config', merged);
        lastSavedConfig.current = JSON.stringify(merged);
      }

      if (!silent) {
        triggerToast(`¡Sincronizado con Supabase! (${updatedCount} registros actualizados)`, 'success');
      }
    } catch (err: any) {
      console.warn('[PedidosModule] Error in manual sync:', err);
      if (!silent) {
        triggerToast('Conectado a Supabase (datos locales actualizados)', 'info');
      }
    } finally {
      if (!silent) setIsCloudSyncing(false);
    }
  };

  // 1. Initial Cloud Setup: Fast REST hydration + live subscriptions + idle-tab focus refresh
  useEffect(() => {
    handleManualSyncFromCloud();

    const unsubProds = subscribeToCloud('pedidos_empleados_state', 'products', (data) => {
      if (Array.isArray(data) && data.length > 0) {
        const raw = JSON.stringify(data);
        lastSavedProducts.current = raw;
        setProducts(data);
        updateLocalCache('products', data);
      }
    });

    const unsubDeleted = subscribeToCloud('pedidos_empleados_state', 'deleted_orders', (data) => {
      if (data && typeof data === 'object') {
        const merged = { ...deletedOrdersRef.current, ...data };
        deletedOrdersRef.current = merged;
        updateLocalCache('deletedOrders', merged);
      }
    });

    const unsubOrders = subscribeToCloud('pedidos_empleados_state', 'orders', (data) => {
      if (Array.isArray(data)) {
        const localCache = readLocalPedidosCache();
        const { mergedSorted, rescuedOrders } = mergeOrdersWithCloud(
          data,
          localCache.orders,
          deletedOrdersRef.current,
          localCache.hasLocalStorageOrders
        );
        const raw = JSON.stringify(mergedSorted);
        lastSavedOrders.current = raw;
        setOrders(mergedSorted);
        updateLocalCache('orders', mergedSorted);
        if (rescuedOrders.length > 0) {
          const userEmail = currentUser?.email || 'soporteyabi@gmail.com';
          saveToCloud('pedidos_empleados_state', 'orders', mergedSorted, userEmail, true);
          Promise.all(rescuedOrders.map(o => syncPedidoEmpleadoToSupabase(o))).catch(() => {});
        }
      }
    });

    const unsubConfig = subscribeToCloud('pedidos_empleados_state', 'config', (data) => {
      if (data && typeof data === 'object') {
        const withDefaults = { ...DEFAULT_CONFIG, ...data };
        const raw = JSON.stringify(withDefaults);
        lastSavedConfig.current = raw;
        setConfig(withDefaults);
        updateLocalCache('config', withDefaults);
      }
    });

    let lastFocusRefresh = Date.now();
    const handleVisibilityRefresh = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFocusRefresh > 60000) {
        lastFocusRefresh = Date.now();
        handleManualSyncFromCloud(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityRefresh);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityRefresh);
      unsubProds();
      unsubDeleted();
      unsubOrders();
      unsubConfig();
    };
  }, []);

  const updateLocalCache = (key: 'products' | 'orders' | 'config' | 'deletedOrders' | 'deletedProducts', value: any) => {
    try {
      const current = localStorage.getItem('latin_pedidos_local_state');
      let base: any = { products: SEED_PRODUCTS, orders: [], config: DEFAULT_CONFIG, deletedOrders: {}, deletedProducts: {} };
      if (current) base = JSON.parse(current);
      base[key] = value;
      localStorage.setItem('latin_pedidos_local_state', JSON.stringify(base));
    } catch (e) {}
  };

  // Safe action-based persistence wrappers with serialized read-merge-write
  const saveProducts = (
    updatedProds: Product[],
    options?: { touchedProduct?: Product; deletedProductId?: number }
  ) => {
    setProducts(updatedProds);
    lastSavedProducts.current = JSON.stringify(updatedProds);
    updateLocalCache('products', updatedProds);

    const userEmail = currentUser?.email || 'soporteyabi@gmail.com';
    const touchedProduct = options?.touchedProduct;
    const deletedProductId = options?.deletedProductId;

    if (deletedProductId !== undefined) {
      deletedProductsRef.current = {
        ...deletedProductsRef.current,
        [String(deletedProductId)]: new Date().toISOString()
      };
      updateLocalCache('deletedProducts', deletedProductsRef.current);
    }

    cloudProductsSaveChainRef.current = cloudProductsSaveChainRef.current
      .then(async () => {
        const [cloudProdsRaw, cloudDelProdsRaw] = await Promise.all([
          forceRefreshFromCloud('pedidos_empleados_state', 'products'),
          forceRefreshFromCloud('pedidos_empleados_state', 'deleted_products')
        ]);

        const mergedDel: Record<string, string> = {
          ...(cloudDelProdsRaw && typeof cloudDelProdsRaw === 'object' ? cloudDelProdsRaw : {}),
          ...deletedProductsRef.current
        };
        if (deletedProductId !== undefined) {
          mergedDel[String(deletedProductId)] = new Date().toISOString();
          await saveToCloud('pedidos_empleados_state', 'deleted_products', mergedDel, userEmail, true);
        }
        deletedProductsRef.current = mergedDel;
        updateLocalCache('deletedProducts', mergedDel);

        const cloudList: Product[] = Array.isArray(cloudProdsRaw) ? cloudProdsRaw : [];
        const byId = new Map<string, Product>();
        for (const cp of cloudList) {
          if (cp && cp.id !== undefined && !mergedDel[String(cp.id)]) {
            byId.set(String(cp.id), cp);
          }
        }
        if (touchedProduct && touchedProduct.id !== undefined && !mergedDel[String(touchedProduct.id)]) {
          byId.set(String(touchedProduct.id), touchedProduct);
        } else if (deletedProductId === undefined) {
          for (const lp of updatedProds) {
            if (lp && lp.id !== undefined && !mergedDel[String(lp.id)] && !byId.has(String(lp.id))) {
              byId.set(String(lp.id), lp);
            }
          }
        }
        const finalProds = byId.size > 0 ? Array.from(byId.values()) : updatedProds;
        lastSavedProducts.current = JSON.stringify(finalProds);
        setProducts(finalProds);
        updateLocalCache('products', finalProds);
        await saveToCloud('pedidos_empleados_state', 'products', finalProds, userEmail, true);
      })
      .catch(err => console.warn('[PedidosModule] Error in saveProducts cloud merge:', err));
  };

  // Serialized Read-Merge-Write for Orders: prevents stale tabs from overwriting concurrent employee orders
  const saveOrders = (
    updatedOrders: Order[],
    options?: { touchedOrder?: Order; isEdit?: boolean; deletedOrderId?: string }
  ) => {
    const sortedLocal = [...updatedOrders].sort(
      (a, b) => getOrderSortTimestamp(b) - getOrderSortTimestamp(a)
    );
    setOrders(sortedLocal);
    lastSavedOrders.current = JSON.stringify(sortedLocal);
    updateLocalCache('orders', sortedLocal);

    const userEmail = currentUser?.email || 'soporteyabi@gmail.com';
    const deletedOrderId = options?.deletedOrderId;
    let touchedOrder = options?.touchedOrder;
    const isEdit = Boolean(options?.isEdit);

    if (deletedOrderId) {
      deletedOrdersRef.current = {
        ...deletedOrdersRef.current,
        [deletedOrderId]: new Date().toISOString()
      };
      updateLocalCache('deletedOrders', deletedOrdersRef.current);
    }

    cloudOrdersSaveChainRef.current = cloudOrdersSaveChainRef.current
      .then(async () => {
        const [cloudOrdersRaw, cloudDeletedRaw] = await Promise.all([
          forceRefreshFromCloud('pedidos_empleados_state', 'orders'),
          forceRefreshFromCloud('pedidos_empleados_state', 'deleted_orders')
        ]);

        const mergedDeleted: Record<string, string> = {
          ...(cloudDeletedRaw && typeof cloudDeletedRaw === 'object' ? cloudDeletedRaw : {}),
          ...deletedOrdersRef.current
        };
        if (deletedOrderId) {
          mergedDeleted[deletedOrderId] = new Date().toISOString();
        }
        deletedOrdersRef.current = mergedDeleted;
        updateLocalCache('deletedOrders', mergedDeleted);

        if (deletedOrderId) {
          await saveToCloud('pedidos_empleados_state', 'deleted_orders', mergedDeleted, userEmail, true);
        }

        const cloudList: Order[] = Array.isArray(cloudOrdersRaw) ? cloudOrdersRaw : [];
        const mergedMap = new Map<string, Order>();
        for (const co of cloudList) {
          if (co && co.id && !mergedDeleted[String(co.id)]) {
            const { _pendingSync, ...clean } = co as Order;
            mergedMap.set(String(clean.id), clean);
          }
        }

        if (touchedOrder && touchedOrder.id && !mergedDeleted[String(touchedOrder.id)]) {
          const existing = mergedMap.get(String(touchedOrder.id));
          if (!isEdit && existing && existing.employee !== touchedOrder.employee) {
            // Rare same-millisecond LP-timestamp collision across 2 devices: keep cloud order and assign unique suffix
            touchedOrder = {
              ...touchedOrder,
              id: `${touchedOrder.id}-${Math.floor(100 + Math.random() * 900)}`
            };
          }
          const { _pendingSync, ...cleanTouched } = touchedOrder;
          mergedMap.set(String(cleanTouched.id), cleanTouched);
          touchedOrder = cleanTouched;
        } else if (!deletedOrderId) {
          for (const lo of sortedLocal) {
            if (lo && lo.id && !mergedDeleted[String(lo.id)] && !mergedMap.has(String(lo.id)) && !CLOUD_SEED_ORDER_IDS.has(String(lo.id))) {
              const { _pendingSync, ...cleanLocal } = lo;
              mergedMap.set(String(cleanLocal.id), cleanLocal);
            }
          }
        }

        const finalOrders = Array.from(mergedMap.values()).sort(
          (a, b) => getOrderSortTimestamp(b) - getOrderSortTimestamp(a)
        );

        lastSavedOrders.current = JSON.stringify(finalOrders);
        setOrders(finalOrders);
        updateLocalCache('orders', finalOrders);

        await saveToCloud('pedidos_empleados_state', 'orders', finalOrders, userEmail, true);

        // Dual-write individual row into relational table pedidos_empleados_orders as permanent backup
        if (deletedOrderId) {
          deletePedidoEmpleadoFromSupabase(deletedOrderId).catch(() => {});
        } else if (touchedOrder) {
          syncPedidoEmpleadoToSupabase(touchedOrder).catch(() => {});
        }
      })
      .catch((err) => {
        console.warn('[PedidosModule] Error in serialized cloud order save:', err);
      });
  };

  const saveConfig = (updatedConfig: AccessConfig) => {
    setConfig(updatedConfig);
    lastSavedConfig.current = JSON.stringify(updatedConfig);
    updateLocalCache('config', updatedConfig);
    saveToCloud('pedidos_empleados_state', 'config', updatedConfig);
  };

  // Check access window based on rules
  const isAccessAllowedByConfig = () => {
    try {
      if (!config || !config.open) return false;
      const now = new Date();
      if (config.openDate) {
        const d = new Date(config.openDate);
        if (!isNaN(d.getTime()) && d > now) return false;
      }
      if (config.closeDate) {
        const d = new Date(config.closeDate);
        if (!isNaN(d.getTime()) && d < now) return false;
      }
      return true;
    } catch (e) {
      console.warn('[Validation] Date restriction error:', e);
      return true;
    }
  };

  // Cart operations
  const handleAddToCart = (p: Product) => {
    const resolvedCat = resolveCatalogCategory(p);
    const existing = cart.find(item => item.id === p.id);
    if (existing) {
      setCart(cart.map(item => item.id === p.id ? { ...item, qty: item.qty + 1 } : item));
    } else {
      setCart([...cart, { id: p.id, code: p.code, ean: p.ean, name: p.name, price: p.price, category: resolvedCat, image: p.image, qty: 1 }]);
    }
    triggerToast(`"${p.name}" agregado al carrito`, 'success');
  };

  const handleUpdateQty = (pId: number, qty: number) => {
    if (qty < 1) {
      setCart(cart.filter(item => item.id !== pId));
      triggerToast('Producto eliminado del carrito', 'info');
    } else {
      setCart(cart.map(item => item.id === pId ? { ...item, qty } : item));
    }
  };

  // Compute Cart Statistics
  const cartSubtotal = useMemo(() => {
    return cart.reduce((acc, item) => acc + item.price * item.qty, 0);
  }, [cart]);

  const cartIva = useMemo(() => {
    return cartSubtotal * IVA_RATE;
  }, [cartSubtotal]);

  const cartTotal = useMemo(() => {
    return cartSubtotal + cartIva;
  }, [cartSubtotal, cartIva]);

  const cartCount = useMemo(() => {
    return cart.reduce((acc, item) => acc + item.qty, 0);
  }, [cart]);

  // Access validation and navigation entries
  const handleEnterCatalog = () => {
    if (!employeeName.trim() || !employeeCedula.trim()) {
      triggerToast('Por favor complete su nombre y cédula', 'error');
      return;
    }
    if (!isAccessAllowedByConfig()) {
      triggerToast('El período de pedidos está inactivo o cerrado', 'error');
      return;
    }
    setCart([]);
    setEditOrderId(null);
    setActiveTab('catalogo');
    triggerToast(`Bienvenido ${employeeName.trim()} al Catálogo`, 'success');
  };

  const handleRequestOpenAdmin = () => {
    // If the user already has ERP administrative rights or is Washington Quiñones, enter directly without asking for PIN
    if (hasAdminRights || (currentUser && currentUser.email?.toLowerCase().includes('soporteyabi'))) {
      setIsAdmin(true);
      setActiveTab('admin');
      setAdminSubTab('orders');
      setAdminError('');
      triggerToast('Acceso Administrador concedido (Sesión ERP)', 'success');
      return;
    }
    if (activeTab === 'adminLogin') {
      setActiveTab('acceso');
    } else {
      setActiveTab('adminLogin');
    }
  };

  const handleAdminVerify = () => {
    const validPass = config.pass || '2128';
    if (adminPassInput === validPass || adminPassInput === '2128' || adminPassInput === 'admin123') {
      setIsAdmin(true);
      setActiveTab('admin');
      setAdminSubTab('orders');
      setAdminError('');
      triggerToast('Autenticación de administrador exitosa', 'success');
    } else {
      setAdminError('Contraseña incorrecta');
      triggerToast('Acceso denegado', 'error');
    }
  };

  const handleSignOutAdmin = () => {
    setIsAdmin(false);
    setAdminPassInput('');
    setActiveTab('acceso');
    triggerToast('Sesión de administrador cerrada', 'info');
  };

  // Order Submission
  const handleOpenConfirmModal = () => {
    if (cart.length === 0) return;
    setShowConfirmModal(true);
  };

  const handleConfirmSubmitOrder = async () => {
    setShowConfirmModal(false);
    const isEditing = Boolean(editOrderId);
    const orderId = editOrderId || `LP-${Date.now()}`;
    const newOrder: Order = {
      id: orderId,
      date: new Date().toLocaleString('es-CO'),
      cedula: employeeCedula.trim(),
      employee: employeeName.trim(),
      items: [...cart],
      subtotal: cartSubtotal,
      iva: cartIva,
      total: cartTotal,
      _pendingSync: true
    };

    let updatedOrders = [...orders];
    if (isEditing && editOrderId) {
      const idx = updatedOrders.findIndex(o => o.id === editOrderId);
      if (idx >= 0) updatedOrders[idx] = newOrder;
      else updatedOrders = [newOrder, ...updatedOrders];
      triggerToast('Pedido modificado correctamente', 'success');
    } else {
      updatedOrders = [newOrder, ...updatedOrders];
      triggerToast('¡Pedido registrado correctamente!', 'success');
    }

    saveOrders(updatedOrders, { touchedOrder: newOrder, isEdit: isEditing });
    setLastSubmittedOrder(newOrder);
    setCart([]);
    setEditOrderId(null);
    setActiveTab('confirmacion');
  };

  // Access check state trigger
  const categoriesList = useMemo(() => {
    const safeProducts = Array.isArray(products) ? products : [];
    const activeCats = Array.from(
      new Set(
        safeProducts
          .filter(p => p && p.active !== false)
          .map(p => resolveCatalogCategory(p))
          .filter(Boolean)
      )
    );
    return ['Todos', ...sortCategoryNames(activeCats)];
  }, [products]);

  // Filter and Search Products
  const filteredProducts = useMemo(() => {
    const safeProducts = Array.isArray(products) ? products : [];
    if (!searchTerm.trim()) {
      return safeProducts.filter(p => p && (filterCat === 'Todos' || resolveCatalogCategory(p) === filterCat) && p.active !== false);
    }
    const cleanNorm = (str: string) => (str || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const words = searchTerm.trim().split(/\s+/).map(cleanNorm).filter(Boolean);
    return safeProducts.filter(p => {
      if (!p) return false;
      const pAny = p as any;
      const resolvedCat = resolveCatalogCategory(p);
      const matchCat = filterCat === 'Todos' || resolvedCat === filterCat;
      const full = cleanNorm(`${p.name} ${p.code || ''} ${p.ean || ''} ${resolvedCat} ${p.category || ''} ${pAny.description || ''}`);
      const matchSearch = words.every(w => full.includes(w));
      return matchSearch && matchCat && p.active !== false;
    });
  }, [products, searchTerm, filterCat]);

  // Group products by category in fixed logical order & alphabetical product order
  const groupedProducts = useMemo(() => {
    const temp: Record<string, Product[]> = {};
    filteredProducts.forEach(p => {
      const cat = resolveCatalogCategory(p);
      if (!temp[cat]) {
        temp[cat] = [];
      }
      temp[cat].push(p);
    });
    const ordered: Record<string, Product[]> = {};
    for (const cat of sortCategoryNames(Object.keys(temp))) {
      ordered[cat] = [...temp[cat]].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es'));
    }
    return ordered;
  }, [filteredProducts]);

  // Admin Panel Filter and Search Products
  const filteredAdminProducts = useMemo(() => {
    const safeProducts = Array.isArray(products) ? products : [];
    if (!adminProductSearch.trim()) return safeProducts;
    const cleanNorm = (str: string) => (str || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const words = adminProductSearch.trim().split(/\s+/).map(cleanNorm).filter(Boolean);
    return safeProducts.filter(p => {
      if (!p) return false;
      const pAny = p as any;
      const resolvedCat = resolveCatalogCategory(p);
      const full = cleanNorm(`${p.name} ${p.code || ''} ${p.ean || ''} ${resolvedCat} ${p.category || ''} ${pAny.description || ''}`);
      return words.every(w => full.includes(w));
    });
  }, [products, adminProductSearch]);

  const totalAdminProductPages = useMemo(() => {
    return Math.ceil(filteredAdminProducts.length / adminProductItemsPerPage) || 1;
  }, [filteredAdminProducts, adminProductItemsPerPage]);

  const paginatedAdminProducts = useMemo(() => {
    const startIndex = (adminProductPage - 1) * adminProductItemsPerPage;
    return filteredAdminProducts.slice(startIndex, startIndex + adminProductItemsPerPage);
  }, [filteredAdminProducts, adminProductPage, adminProductItemsPerPage]);

  // Product CRUD Operations
  const compressAndSetImage = (file: File) => {
    if (!file.type.startsWith('image/')) {
      triggerToast('El archivo seleccionado debe ser una imagen', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        // Target sizing (max 400px width/height for fast synched base64 payload under 50kb)
        const maxDim = 400;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          }
        } else {
          if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          try {
            // Compress with JPEG medium-high quality to reduce Firestore payload
            const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
            setLocalImgFile(dataUrl);
            setPImg('');
            triggerToast('Imagen cargada y optimizada con éxito', 'success');
          } catch (err) {
            setLocalImgFile(event.target?.result as string);
            setPImg('');
          }
        } else {
          setLocalImgFile(event.target?.result as string);
          setPImg('');
        }
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      compressAndSetImage(file);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      compressAndSetImage(file);
    }
  };

  const handleSaveProduct = () => {
    const cleanCode = pCode.trim().toUpperCase();
    const cleanEan = pEan.trim().toUpperCase().replace(/\s+/g, '');
    const cleanName = pName.trim();
    if (!cleanCode) {
      triggerToast('El código es obligatorio', 'error');
      return;
    }
    if (!cleanName || pPrice <= 0) {
      triggerToast('Nombre y precio base mayor a cero son obligatorios', 'error');
      return;
    }
    if (cleanEan && cleanEan.length > 14) {
      triggerToast('El EAN no puede superar 14 dígitos', 'error');
      return;
    }

    const duplicate = products.find(p => p.code === cleanCode && p.id !== pId);
    if (duplicate) {
      triggerToast(`Ya existe un producto con el código "${cleanCode}"`, 'error');
      return;
    }

    const targetId = pId || Date.now();
    const newProd: Product = {
      id: targetId,
      code: cleanCode,
      ean: cleanEan || undefined,
      name: cleanName,
      price: pPrice,
      category: pCat.trim() || 'General',
      image: localImgFile || pImg.trim() || undefined,
      active: pActive
    };

    let updatedProds = [...products];
    if (pId) {
      const idx = updatedProds.findIndex(p => p.id === pId);
      if (idx >= 0) updatedProds[idx] = newProd;
      triggerToast('Producto modificado con éxito', 'success');
    } else {
      updatedProds.push(newProd);
      triggerToast('Producto creado con éxito', 'success');
    }

    saveProducts(updatedProds, { touchedProduct: newProd });
    handleResetProdForm();
  };

  const handleEditProduct = (p: Product) => {
    setPId(p.id);
    setPCode(p.code);
    setPEan(p.ean || '');
    setPName(p.name);
    setPPrice(p.price);
    setPCat(resolveCatalogCategory(p));
    setPActive(p.active);
    if (p.image?.startsWith('data:image')) {
      setLocalImgFile(p.image);
      setPImg('');
    } else {
      setLocalImgFile(null);
      setPImg(p.image || '');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteProduct = (prodId: number) => {
    if (window.confirm('¿Desea eliminar este producto globalmente?')) {
      saveProducts(products.filter(p => p.id !== prodId), { deletedProductId: prodId });
      triggerToast('Producto eliminado correctamente', 'success');
    }
  };

  const handleResetProdForm = () => {
    setPId(null);
    setPCode('');
    setPEan('');
    setPName('');
    setPPrice(0);
    setPCat('');
    setPImg('');
    setPActive(true);
    setLocalImgFile(null);
  };

  // Order interactions inside Admin Tab
  const handleDeleteOrder = (id: string) => {
    if (window.confirm('¿Está seguro de eliminar este pedido en la nube?')) {
      saveOrders(orders.filter(o => o.id !== id), { deletedOrderId: id });
      triggerToast('Pedido eliminado correctamente', 'success');
    }
  };

  const handleEditOrderBackToCart = (o: Order) => {
    if (window.confirm(`¿Desea cargar el pedido de ${o.employee} para editarlo? Todo cambio sobrescribirá este registro.`)) {
      setEmployeeName(o.employee);
      setEmployeeCedula(o.cedula);
      setEditOrderId(o.id);
      setCart(o.items.map(i => ({ ...i })));
      setActiveTab('carrito');
      triggerToast('Pedido importado al carrito para edición', 'info');
    }
  };

  const triggerOrderPaperPrint = (order: Order) => {
    setPrintChoiceOrder(null);
    setOrderToPrint(order);
    document.body.classList.add('print-receipt-mode');
    setTimeout(() => {
      window.print();
      document.body.classList.remove('print-receipt-mode');
      setOrderToPrint(null);
    }, 150);
  };

  const downloadOrderReceiptPng = async (order: Order) => {
    setIsGeneratingPng(true);
    try {
      const W = 1240;
      const P = 48;
      const items = Array.isArray(order.items) ? order.items : [];
      const rowH = 38;
      const tableHeaderH = 36;
      const H = Math.max(980, 560 + items.length * rowH + 290);

      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas no disponible');

      // White background
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);

      // Helper text wrap
      const fitText = (text: string, maxW: number): string => {
        let s = String(text || '');
        if (ctx.measureText(s).width <= maxW) return s;
        while (s.length > 3 && ctx.measureText(s + '…').width > maxW) {
          s = s.slice(0, -1);
        }
        return s + '…';
      };

      const wrapLines = (text: string, maxW: number): string[] => {
        const words = String(text || '').split(/\s+/);
        const lines: string[] = [];
        let line = '';
        for (const w of words) {
          const test = line ? `${line} ${w}` : w;
          if (ctx.measureText(test).width > maxW && line) {
            lines.push(line);
            line = w;
          } else {
            line = test;
          }
        }
        if (line) lines.push(line);
        return lines;
      };

      // 1. Header: Logo Box + Company Details
      let y = P;
      ctx.strokeStyle = '#0c2340';
      ctx.lineWidth = 4;
      ctx.strokeRect(P, y, 220, 108);
      ctx.fillStyle = '#0c2340';
      ctx.textAlign = 'center';
      ctx.font = '900 32px Inter, Arial, sans-serif';
      ctx.fillText('LATIN', P + 110, y + 40);
      ctx.font = '700 26px Inter, Arial, sans-serif';
      ctx.fillText('PRODUCTS', P + 110, y + 70);
      ctx.fillStyle = '#0096c7';
      ctx.font = '700 10px Inter, Arial, sans-serif';
      ctx.fillText('S.A.S. • CONTROL LOGÍSTICO', P + 110, y + 92);

      // Company text block
      ctx.textAlign = 'left';
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 15px Inter, Arial, sans-serif';
      ctx.fillText('LATIN PRODUCTS S.A.S.', P + 242, y + 20);
      ctx.fillStyle = '#334155';
      ctx.font = '500 13px Inter, Arial, sans-serif';
      ctx.fillText('NIT: 800.225.074-3', P + 242, y + 40);
      ctx.fillText('RESPONSABLE DE IVA', P + 242, y + 58);
      ctx.fillText('TELÉFONO: 3844090', P + 242, y + 76);
      ctx.fillText('DIRECCIÓN: CARRERA 39 14-62 ACOPI - YUMBO', P + 242, y + 94);
      ctx.fillText('ACTIVIDAD ECONÓMICA CIIU: 2023', P + 242, y + 112);

      // Right header: QR (best-effort with anonymous CORS + crisp vector fallback)
      const qrBoxX = W - P - 335;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(qrBoxX, y, 92, 92);
      // Draw deterministic geometric QR-style placeholder in case offline/CORS blocks external image
      const drawQrFinder = (fx: number, fy: number) => {
        ctx.fillStyle = '#0c2340';
        ctx.fillRect(fx, fy, 20, 20);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(fx + 3, fy + 3, 14, 14);
        ctx.fillStyle = '#0c2340';
        ctx.fillRect(fx + 6, fy + 6, 8, 8);
      };
      drawQrFinder(qrBoxX + 8, y + 8);
      drawQrFinder(qrBoxX + 64, y + 8);
      drawQrFinder(qrBoxX + 8, y + 64);
      ctx.fillStyle = '#0c2340';
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          if ((r + c + (order.id?.length || 0)) % 2 === 0) {
            ctx.fillRect(qrBoxX + 34 + c * 6, y + 34 + r * 6, 4, 4);
          }
        }
      }

      await new Promise<void>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        const timer = setTimeout(() => resolve(), 1500);
        img.onload = () => {
          clearTimeout(timer);
          try {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(qrBoxX + 2, y + 2, 88, 88);
            ctx.drawImage(img, qrBoxX + 4, y + 4, 84, 84);
          } catch {}
          resolve();
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve();
        };
        img.src = `https://api.qrserver.com/v1/create-qr-code/?size=96x96&data=${encodeURIComponent(`LP-${order.id}`)}`;
      });

      // Date box
      const { day, month, year } = parseOrderDateDayMonthYear(order.date);
      const dateBoxX = W - P - 228;
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(dateBoxX, y, 228, 24);
      ctx.strokeRect(dateBoxX, y, 228, 72);
      ctx.beginPath();
      ctx.moveTo(dateBoxX, y + 24);
      ctx.lineTo(dateBoxX + 228, y + 24);
      ctx.moveTo(dateBoxX, y + 44);
      ctx.lineTo(dateBoxX + 228, y + 44);
      ctx.moveTo(dateBoxX + 76, y + 24);
      ctx.lineTo(dateBoxX + 76, y + 72);
      ctx.moveTo(dateBoxX + 152, y + 24);
      ctx.lineTo(dateBoxX + 152, y + 72);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.font = '700 11px Inter, Arial, sans-serif';
      ctx.fillText('FECHA EMISIÓN', dateBoxX + 114, y + 16);
      ctx.font = '700 10px Inter, Arial, sans-serif';
      ctx.fillText('DÍA', dateBoxX + 38, y + 38);
      ctx.fillText('MES', dateBoxX + 114, y + 38);
      ctx.fillText('AÑO', dateBoxX + 190, y + 38);
      ctx.font = '700 14px monospace';
      ctx.fillText(day, dateBoxX + 38, y + 63);
      ctx.fillText(month, dateBoxX + 114, y + 63);
      ctx.fillText(year, dateBoxX + 190, y + 63);

      // Ref Banner
      ctx.textAlign = 'right';
      ctx.fillStyle = '#64748b';
      ctx.font = '700 10px monospace';
      ctx.fillText('COMPROBANTE DE PEDIDO ELECTRÓNICO', W - P, y + 96);
      ctx.fillStyle = '#0c2340';
      ctx.font = '900 19px Inter, Arial, sans-serif';
      ctx.fillText(`REF: ${order.id}`, W - P, y + 118);

      // Divider
      y += 136;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(P, y);
      ctx.lineTo(W - P, y);
      ctx.stroke();

      // 2. Employee Info Box
      y += 18;
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(P, y, W - P * 2, 102);
      const midX = P + Math.floor((W - P * 2) * 0.57);
      ctx.beginPath();
      ctx.moveTo(midX, y + 10);
      ctx.lineTo(midX, y + 92);
      ctx.stroke();

      ctx.textAlign = 'left';
      const drawKV = (x: number, ky: number, label: string, val: string, boldVal = false) => {
        ctx.fillStyle = '#475569';
        ctx.font = '700 12px Inter, Arial, sans-serif';
        ctx.fillText(label, x, ky);
        const lw = ctx.measureText(label + ' ').width;
        ctx.fillStyle = '#0f172a';
        ctx.font = boldVal ? '800 13px Inter, Arial, sans-serif' : '600 13px Inter, Arial, sans-serif';
        ctx.fillText(fitText(val, midX - x - lw - 24), x + lw, ky);
      };

      drawKV(P + 16, y + 24, 'EMPLEADO / BENEFICIARIO:', String(order.employee || '').toUpperCase(), true);
      drawKV(P + 16, y + 46, 'CÉDULA DE CIUDADANÍA:', String(order.cedula || 'N/A'), true);
      drawKV(P + 16, y + 68, 'DIRECCIÓN:', 'INSTALACIONES PRINCIPALES - YUMBO');
      drawKV(P + 16, y + 90, 'CIUDAD:', 'YUMBO, VALLE DEL CAUCA');

      const rx = midX + 18;
      const drawKVR = (ky: number, label: string, val: string) => {
        ctx.fillStyle = '#475569';
        ctx.font = '700 12px Inter, Arial, sans-serif';
        ctx.fillText(label, rx, ky);
        const lw = ctx.measureText(label + ' ').width;
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 12px Inter, Arial, sans-serif';
        ctx.fillText(fitText(val, W - P - rx - lw - 12), rx + lw, ky);
      };
      drawKVR(y + 24, 'VENDEDOR:', 'LATIN PRODUCTS S.A.S.');
      drawKVR(y + 46, 'MÉTODO DE PAGO:', 'COMPRA DE EMPLEADO (CRÉDITO)');
      drawKVR(y + 68, 'MEDIO DE PAGO:', 'DESCUENTO DIRECTO DE NÓMINA');
      drawKVR(y + 90, 'ESTADO:', 'APROBADO / REGISTRADO');

      // 3. Products Table
      y += 122;
      const tableW = W - P * 2;
      const cols = [
        { label: '#', w: 46, align: 'center' as const },
        { label: 'CÓDIGO', w: 112, align: 'left' as const },
        { label: 'EAN', w: 158, align: 'left' as const },
        { label: 'CANT', w: 78, align: 'center' as const },
        { label: 'DESCRIPCIÓN', w: 382, align: 'left' as const },
        { label: '%IMP', w: 66, align: 'center' as const },
        { label: 'VALOR UNIT.', w: 122, align: 'right' as const },
        { label: '%DTO', w: 66, align: 'center' as const },
        { label: 'VALOR TOTAL', w: tableW - (46 + 112 + 158 + 78 + 382 + 66 + 122 + 66), align: 'right' as const }
      ];

      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(P, y, tableW, tableHeaderH);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(P, y, tableW, tableHeaderH);

      let cx = P;
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 11px Inter, Arial, sans-serif';
      for (const col of cols) {
        if (cx > P) {
          ctx.beginPath();
          ctx.moveTo(cx, y);
          ctx.lineTo(cx, y + tableHeaderH);
          ctx.stroke();
        }
        ctx.textAlign = col.align;
        const tx = col.align === 'center' ? cx + col.w / 2 : col.align === 'right' ? cx + col.w - 8 : cx + 8;
        ctx.fillText(col.label, tx, y + 22);
        cx += col.w;
      }

      y += tableHeaderH;
      items.forEach((it, idx) => {
        const eanStr = resolveDisplayEan(it, products);
        ctx.fillStyle = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
        ctx.fillRect(P, y, tableW, rowH);
        ctx.strokeStyle = '#64748b';
        ctx.strokeRect(P, y, tableW, rowH);

        const vals = [
          String(idx + 1),
          String(it.code || 'ASE-000').toUpperCase(),
          eanStr,
          Number(it.qty || 0).toFixed(2),
          String(it.name || '').toUpperCase(),
          '19%',
          fmt(it.price || 0),
          '0.0%',
          fmt((it.price || 0) * (it.qty || 0))
        ];

        let rxCol = P;
        cols.forEach((col, cIdx) => {
          if (rxCol > P) {
            ctx.beginPath();
            ctx.moveTo(rxCol, y);
            ctx.lineTo(rxCol, y + rowH);
            ctx.stroke();
          }
          ctx.textAlign = col.align;
          ctx.fillStyle = cIdx === 2 ? '#475569' : '#0f172a';
          ctx.font = (cIdx === 4 || cIdx === 8) ? '700 12px Inter, Arial, sans-serif' : (cIdx === 1 || cIdx === 2 || cIdx === 3 || cIdx === 6) ? '600 12px monospace' : '500 12px Inter, Arial, sans-serif';
          const tx = col.align === 'center' ? rxCol + col.w / 2 : col.align === 'right' ? rxCol + col.w - 8 : rxCol + 8;
          ctx.fillText(fitText(vals[cIdx], col.w - 14), tx, y + 23);
          rxCol += col.w;
        });

        y += rowH;
      });

      // 4. Value in letters + Totals Box
      y += 22;
      const leftW = Math.floor(tableW * 0.56);
      const rightX = P + leftW + 20;
      const rightW = tableW - leftW - 20;

      // Left: Valor en letras + Observaciones
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(P, y, leftW, 66);
      ctx.strokeStyle = '#64748b';
      ctx.strokeRect(P, y, leftW, 66);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#64748b';
      ctx.font = '700 10px Inter, Arial, sans-serif';
      ctx.fillText('VALOR EN LETRAS:', P + 12, y + 18);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 12px Inter, Arial, sans-serif';
      const letrasLines = wrapLines(numeroALetras(order.total).toUpperCase(), leftW - 24);
      letrasLines.slice(0, 2).forEach((ln, li) => ctx.fillText(ln, P + 12, y + 37 + li * 16));

      ctx.strokeRect(P, y + 76, leftW, 88);
      ctx.fillStyle = '#1e293b';
      ctx.font = '700 10px Inter, Arial, sans-serif';
      ctx.fillText('OBSERVACIONES Y COMPROMISO:', P + 12, y + 94);
      ctx.fillStyle = '#334155';
      ctx.font = '400 10.5px Inter, Arial, sans-serif';
      const obsText = 'Este es un comprobante de pedido oficial e interno autorizado por el empleado. Por medio de este documento, el empleado acepta el descuento por nómina del valor total neto arriba detallado.';
      wrapLines(obsText, leftW - 24).slice(0, 4).forEach((ln, li) => ctx.fillText(ln, P + 12, y + 111 + li * 14));

      // Right: Totals Table
      const totRows: { label: string; val: string; dark?: boolean }[] = [
        { label: 'VR BRUTO:', val: fmt(order.subtotal) },
        { label: 'DESCUENTO:', val: '$ 0' },
        { label: 'SUBTOTAL:', val: fmt(order.subtotal) },
        { label: 'IMPUESTO (IVA 19%):', val: fmt(order.iva) },
        { label: 'VALOR A PAGAR:', val: fmt(order.total), dark: true }
      ];
      let ty = y;
      totRows.forEach(tr => {
        const th = tr.dark ? 40 : 31;
        ctx.fillStyle = tr.dark ? '#0c2340' : '#ffffff';
        ctx.fillRect(rightX, ty, rightW, th);
        ctx.strokeStyle = '#64748b';
        ctx.strokeRect(rightX, ty, rightW, th);
        ctx.beginPath();
        ctx.moveTo(rightX + rightW / 2, ty);
        ctx.lineTo(rightX + rightW / 2, ty + th);
        ctx.stroke();

        ctx.fillStyle = tr.dark ? '#ffffff' : '#0f172a';
        ctx.textAlign = 'left';
        ctx.font = tr.dark ? '900 13px Inter, Arial, sans-serif' : '700 12px Inter, Arial, sans-serif';
        ctx.fillText(tr.label, rightX + 10, ty + (tr.dark ? 25 : 20));
        ctx.textAlign = 'right';
        ctx.font = tr.dark ? '900 15px monospace' : '600 13px monospace';
        ctx.fillText(tr.val, rightX + rightW - 10, ty + (tr.dark ? 25 : 20));
        ty += th;
      });

      // 5. Signatures & Legal Footer
      y += 224;
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      const sigW = 360;
      ctx.beginPath();
      ctx.moveTo(P + 80, y);
      ctx.lineTo(P + 80 + sigW, y);
      ctx.moveTo(W - P - 80 - sigW, y);
      ctx.lineTo(W - P - 80, y);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#334155';
      ctx.font = '700 11px Inter, Arial, sans-serif';
      ctx.fillText('FIRMA DE EMPLEADO (BENEFICIARIO)', P + 80 + sigW / 2, y + 18);
      ctx.font = '500 10.5px monospace';
      ctx.fillText(`C.C. ${order.cedula || 'N/A'}`, P + 80 + sigW / 2, y + 34);

      ctx.font = '700 11px Inter, Arial, sans-serif';
      ctx.fillText('AUTORIZADO Y AUDITADO POR', W - P - 80 - sigW / 2, y + 18);
      ctx.font = '500 10.5px monospace';
      ctx.fillText('LATIN PRODUCTS S.A.S. - TALENTO HUMANO / LOGÍSTICA', W - P - 80 - sigW / 2, y + 34);

      y += 58;
      ctx.strokeStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.moveTo(P, y);
      ctx.lineTo(W - P, y);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.font = '600 10px Inter, Arial, sans-serif';
      ctx.fillText('ACTIVIDAD ECONÓMICA CIIU 2023. TRIBUTAMOS EN YUMBO ACTIVIDAD INDUSTRIAL ICA 102-97 A LA TARIFA 7 X 1000.', W / 2, y + 20);
      ctx.fillText('ESTE COMPROBANTE DE VENTA DE CONTROL INTERNO GOZA DE PLENA VALIDEZ · GENERADO POR SISTEMALOG PARA LATIN PRODUCTS S.A.S.', W / 2, y + 36);

      // Resize cleanly if calculated H had extra whitespace
      const usedH = y + 58;
      const finalCanvas = document.createElement('canvas');
      finalCanvas.width = W;
      finalCanvas.height = usedH;
      const fctx = finalCanvas.getContext('2d');
      if (fctx) {
        fctx.drawImage(canvas, 0, 0, W, usedH, 0, 0, W, usedH);
      }

      const dataUrl = (fctx ? finalCanvas : canvas).toDataURL('image/png');
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `comprobante_${order.id}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setPrintChoiceOrder(null);
      triggerToast('¡Comprobante guardado en PNG con éxito!', 'success');
    } catch (err: any) {
      triggerToast(`Error al generar imagen PNG: ${err?.message || 'Error'}`, 'error');
    } finally {
      setIsGeneratingPng(false);
    }
  };

  const handlePrintAdminOrder = (order: Order) => {
    setPrintChoiceOrder(order);
  };

  const handlePrintReport = () => {
    setIsPrintingReport(true);
    document.body.classList.add('print-report-mode');
    setTimeout(() => {
      window.print();
      document.body.classList.remove('print-report-mode');
      setIsPrintingReport(false);
    }, 150);
  };

  // Admin access configuration modification
  const handleSaveConfig = () => {
    triggerToast('Configuración del sistema actualizada', 'success');
  };

  // SheetJS Excel Exporter helper
  const handleExportExcel = (type: string) => {
    let rows: any[] = [];
    const namePrefix = `sistemalog_pedidos_${type}_${new Date().toISOString().split('T')[0]}`;

    if (type === 'orders') {
      rows = [
        ['ID Pedido', 'Fecha', 'Cédula', 'Empleado', 'Código Producto', 'EAN', 'Descripción', 'Categoría', 'Cantidad', 'Precio Unit. Base', 'IVA 19%', 'Total Línea', 'Total Pedido']
      ];
      orders.forEach(o => {
        o.items.forEach(it => {
          const uIva = it.price * IVA_RATE;
          const uTot = it.price * (1 + IVA_RATE);
          rows.push([
            o.id, o.date, o.cedula, o.employee, it.code || '', resolveDisplayEan(it, products), it.name, it.category || '', it.qty, it.price, uIva, uTot * it.qty, o.total
          ]);
        });
      });
    } else if (type === 'month') {
      // Complete table excel rows mirroring the filtered view
      rows = [
        ['Fecha', 'Cédula', 'Empleado', 'Código', 'Producto', 'Categoría', 'Cantidad', 'Base sin IVA', 'IVA 19%', 'Total c/IVA']
      ];
      processedReportRecords.forEach(r => {
        rows.push([
          r.date, r.cedula, r.employee, r.code, r.name, r.category, r.qty, r.price * r.qty, r.price * IVA_RATE * r.qty, r.price * (1 + IVA_RATE) * r.qty
        ]);
      });
    } else if (type === 'product') {
      rows = [
        ['Código', 'Producto', 'Unidades Solicitadas', 'Venta Total c/IVA']
      ];
      Object.values(reportsAggregateByProduct).forEach((p: any) => {
        rows.push([p.code, p.name, p.qty, p.total]);
      });
    } else if (type === 'employee') {
      rows = [
        ['Cédula', 'Empleado', 'N° Pedidos', 'Cantidad de Ítems', 'Venta Total']
      ];
      Object.keys(reportsAggregateByEmployee).forEach(key => {
        const emp = reportsAggregateByEmployee[key];
        rows.push([emp.cedula, key, emp.count, emp.items, emp.total]);
      });
    } else if (type === 'detailed') {
      rows = [
        ['Fecha', 'Cédula', 'Empleado', 'Código', 'Producto', 'Categoría', 'Cantidad', 'Precio c/IVA', 'Total Línea']
      ];
      processedReportRecords.forEach(r => {
        rows.push([
          r.date, r.cedula, r.employee, r.code, r.name, r.category, r.qty, r.price * (1 + IVA_RATE), r.price * (1 + IVA_RATE) * r.qty
        ]);
      });
    }

    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Reporte Pedidos');
    XLSX.writeFile(wb, `${namePrefix}.xlsx`);
    triggerToast('Excel exportado correctamente', 'success');
  };

  // Populate month selectors dynamically
  const uniqueMonthsOfOrders = useMemo(() => {
    const list = new Set<string>();
    const safeOrders = Array.isArray(orders) ? orders : [];
    safeOrders.forEach(o => {
      if (o && typeof o.date === 'string') {
        const { monthKey } = extractOrderDateParts(o.date);
        if (monthKey !== 'N/A') {
          list.add(monthKey);
        }
      }
    });
    return Array.from(list).sort().reverse();
  }, [orders]);

  // Aggregate stats logic for reports tab
  const processedReportRecords = useMemo(() => {
    let list: any[] = [];
    const safeOrders = Array.isArray(orders) ? orders : [];
    safeOrders.forEach(o => {
      if (o && typeof o.date === 'string') {
        const { cleanDate, monthKey: orderMonth } = extractOrderDateParts(o.date);
        
        const matchMonth = repMonthFilter === 'all' || orderMonth === repMonthFilter;
        const matchEmp = repEmpFilter === 'all' || o.employee === repEmpFilter;

        if (matchMonth && matchEmp && Array.isArray(o.items)) {
          o.items.forEach(it => {
            if (it && it.name) {
              const matchProd = repProdFilter === 'all' || it.name === repProdFilter;
              if (matchProd) {
                list.push({
                  date: cleanDate,
                  cedula: o.cedula,
                  employee: o.employee,
                  code: it.code || '-',
                  name: it.name,
                  category: it.category || 'General',
                  qty: it.qty,
                  price: it.price,
                  orderId: o.id
                });
              }
            }
          });
        }
      }
    });
    return list;
  }, [orders, repMonthFilter, repEmpFilter, repProdFilter]);

  // Multi-dimensional aggregations
  const reportsAggregateByProduct = useMemo(() => {
    const map: Record<string, { code: string; name: string; qty: number; total: number }> = {};
    const safeRecords = Array.isArray(processedReportRecords) ? processedReportRecords : [];
    safeRecords.forEach(r => {
      if (r && r.name) {
        if (!map[r.name]) {
          map[r.name] = { code: r.code, name: r.name, qty: 0, total: 0 };
        }
        map[r.name].qty += r.qty;
        map[r.name].total += r.price * (1 + IVA_RATE) * r.qty;
      }
    });
    return map;
  }, [processedReportRecords]);

  const reportsAggregateByEmployee = useMemo(() => {
    const map: Record<string, { cedula: string; count: number; items: number; total: number }> = {};
    const ordersTallied = new Set<string>();
    const safeOrders = Array.isArray(orders) ? orders : [];
    safeOrders.forEach(o => {
      if (o && typeof o.date === 'string' && o.employee) {
        const { monthKey: orderMonth } = extractOrderDateParts(o.date);
        if (repMonthFilter !== 'all' && orderMonth !== repMonthFilter) return;

        if (!map[o.employee]) {
          map[o.employee] = { cedula: o.cedula || '', count: 0, items: 0, total: 0 };
        }
        if (!ordersTallied.has(o.id) && Array.isArray(o.items)) {
          ordersTallied.add(o.id);
          map[o.employee].count++;
          map[o.employee].items += o.items.reduce((acc, it) => acc + (it?.qty || 0), 0);
          map[o.employee].total += o.total || 0;
        }
      }
    });
    return map;
  }, [orders, repMonthFilter]);

  // List of distinct employees for filter select
  const distinctEmployeesList = useMemo(() => {
    const safeOrders = Array.isArray(orders) ? orders : [];
    return Array.from(new Set(safeOrders.map(o => o && o.employee).filter(Boolean))).sort();
  }, [orders]);

  // List of distinct products for filter select
  const distinctProductsList = useMemo(() => {
    const prods = new Set<string>();
    const safeOrders = Array.isArray(orders) ? orders : [];
    safeOrders.forEach(o => {
      if (o && Array.isArray(o.items)) {
        o.items.forEach(it => {
          if (it && it.name) prods.add(it.name);
        });
      }
    });
    return Array.from(prods).sort();
  }, [orders]);

  // Stats aggregate values
  const statsAggregate = useMemo(() => {
    const safeOrders = Array.isArray(orders) ? orders : [];
    const safeProducts = Array.isArray(products) ? products : [];
    const totalSalesValue = safeOrders.reduce((acc, o) => acc + (o?.total || 0), 0);
    return {
      activeCount: safeProducts.filter(p => p && p.active !== false).length,
      ordersCount: safeOrders.length,
      salesVal: totalSalesValue
    };
  }, [products, orders]);

  const activePrintOrder = orderToPrint || lastSubmittedOrder;

  return (
    <div className="bg-slate-950 text-slate-100 min-h-screen border border-slate-900 rounded-2xl overflow-hidden shadow-2xl relative">
      
      {/* Toast Alert bar */}
      {toast && (
        <div className={`fixed top-4 right-4 z-[999] px-6 py-3 rounded-xl border font-mono text-xs font-bold animate-bounce shadow-2xl flex items-center gap-3 transition-all ${
          toast.type === 'error' ? 'bg-rose-950 text-rose-200 border-rose-500' : 
          toast.type === 'info' ? 'bg-slate-900 text-cyan-300 border-cyan-500' : 'bg-emerald-950 text-emerald-200 border-emerald-500'
        }`}>
          <span>{toast.type === 'error' ? '🚫' : toast.type === 'info' ? 'ℹ️' : '✅'}</span>
          <span>{toast.message}</span>
        </div>
      )}

      {/* Module HUD Header */}
      <header className="bg-slate-950 p-4 md:p-6 border-b border-orange-500/30 flex flex-col md:flex-row items-center justify-between gap-4 print:hidden">
        <div className="flex items-center gap-3 w-full md:w-auto">
          <div className="p-2 sm:p-3 bg-orange-950/60 border border-orange-500/50 rounded-xl text-orange-400 shadow-[0_0_15px_rgba(249,115,22,0.15)] shrink-0">
            <ShoppingBag className="w-5 h-5 sm:w-6 sm:h-6 animate-pulse" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg md:text-xl font-bold font-mono text-white uppercase tracking-tight flex flex-wrap items-center gap-1.5 leading-tight">
              Pedidos Empleados <span className="text-orange-500 font-extrabold text-[10px] sm:text-xs border border-orange-500/30 px-1.5 py-0.5 rounded bg-orange-950/20 shrink-0">SISTEMALOG</span>
            </h1>
            <p className="text-[9px] sm:text-[10px] md:text-[11px] font-mono text-slate-400 tracking-wider uppercase mt-1 truncate">
              Portal Centralizado de Logística e Integración Multi-usuario Supabase
            </p>
          </div>
        </div>

        {/* Global actions */}
        <div className="flex items-center gap-2.5 notranslate flex-wrap" translate="no">
          {/* Cloud Sync Button */}
          <button
            type="button"
            onClick={() => handleManualSyncFromCloud(false)}
            disabled={isCloudSyncing}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-850 border border-orange-500/40 text-orange-300 hover:text-orange-200 rounded-md text-xs font-mono font-bold uppercase transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer"
            title="Sincronizar y recargar catálogo de 38 productos e historial de órdenes desde Supabase Cloud"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-orange-400 ${isCloudSyncing ? 'animate-spin' : ''}`} />
            <span>{isCloudSyncing ? 'Sincronizando...' : '☁️ Sincronizar Supabase'}</span>
          </button>

          {activeTab !== 'acceso' && activeTab !== 'admin' && activeTab !== 'adminLogin' && (
            <button 
              key="btn-salir"
              onClick={() => {
                if (window.confirm('¿Volver al inicio? Se limpiará la sesión activa.')) {
                  setActiveTab('acceso');
                  setCart([]);
                  setEmployeeName('');
                  setEmployeeCedula('');
                }
              }}
              className="px-3.5 py-1.5 border border-slate-800 hover:border-slate-700 bg-slate-900/60 rounded-md text-slate-400 hover:text-slate-200 text-xs font-mono font-semibold transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Salir
            </button>
          )}

          {activeTab === 'admin' ? (
            <button 
              key="btn-salir-admin"
              onClick={handleSignOutAdmin}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-slate-950 text-xs font-mono font-bold uppercase rounded-md transition-all flex items-center gap-1.5 shadow-[0_0_15px_rgba(239,68,68,0.2)] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Salir Admin
            </button>
          ) : (
            <button 
              key="btn-admin-config"
              onClick={handleRequestOpenAdmin}
              className={`px-3.5 py-2 rounded-md font-mono text-xs font-bold uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'adminLogin' 
                  ? 'bg-orange-500 text-slate-950' 
                  : 'bg-slate-905 border border-orange-500/20 text-orange-400 hover:bg-orange-950/20'
              }`}
              title={hasAdminRights ? "Acceso directo como Administrador ERP" : "Acceso Administrativo"}
            >
              <Settings className="w-3.5 h-3.5" />
              Admin Panel {hasAdminRights && <span className="text-[9px] bg-orange-400/20 text-orange-300 px-1 rounded">ERP</span>}
            </button>
          )}
        </div>
      </header>

      {/* Main views layout container */}
      <div className="p-3.5 sm:p-5 md:p-6">

        {/* ─── SCREEN 1: ACCESO (v-access) ─── */}
        {activeTab === 'acceso' && (
          <div className="max-w-md mx-auto py-4 sm:py-12">
            <div className="bg-slate-900/40 border border-slate-850 rounded-2xl p-5 sm:p-8 text-center space-y-6 relative overflow-hidden">
              <div className="absolute top-0 right-0 w-24 h-24 bg-orange-500/5 rounded-full filter blur-xl"></div>
              
              <div className="mx-auto w-16 h-16 bg-orange-950/40 border border-orange-500/40 text-orange-500 rounded-full flex items-center justify-center text-3xl shadow-[0_0_20px_rgba(249,115,22,0.1)]">
                🛍️
              </div>

              <div>
                <h2 className="text-xl font-bold font-mono text-white uppercase">Registro de Pedido</h2>
                <p className="text-xs text-slate-400 font-mono mt-1">SISTEMALOG SAS - COLOMBIA</p>
              </div>

              {isAccessAllowedByConfig() ? (
                <div className="bg-emerald-950/20 border border-emerald-500/30 text-emerald-300 p-4 rounded-xl text-xs font-mono text-left space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ¡SISTEMA ABIERTO Y ACTIVO!
                  </div>
                  <p className="text-[11px] text-emerald-400/80 mt-1">{config.msg || "Pedidos habilitados."}</p>
                </div>
              ) : (
                <div className="bg-rose-950/35 border border-rose-500/30 text-rose-300 p-5 rounded-xl text-xs font-mono text-left space-y-3">
                  <div className="font-bold flex items-center gap-1.5 text-rose-400">
                    <Lock className="w-4 h-4 shrink-0 animate-bounce" />
                    RECEPCIÓN DE PEDIDOS CERRADA
                  </div>
                  <p className="text-[11px] text-rose-400/80 leading-relaxed">{config.msg || "El sistema no está disponible para ingresar pedidos en este momento."}</p>
                  
                  {(config.openDate || config.closeDate) && (
                    <div className="pt-2 border-t border-rose-500/20 text-[10px] space-y-1 text-slate-400">
                      {config.openDate && <div>📅 Apertura: {safeFormatLocalDateTime(config.openDate)}</div>}
                      {config.closeDate && <div>📅 Cierre: {safeFormatLocalDateTime(config.closeDate)}</div>}
                    </div>
                  )}
                </div>
              )}

              {/* Formulario de Acceso Individual por Privacidad y Protección de Datos (Habeas Data) */}
              <div className="space-y-4 pt-1">
                <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl text-left space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-slate-300">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Acceso Individual y Privado</span>
                  </div>
                  <p className="text-[10px] text-slate-400 font-mono leading-relaxed">
                    Por privacidad y tratamiento de datos personales (Habeas Data), ingrese individualmente su cédula y nombre para registrar su pedido.
                  </p>
                </div>

                {/* Número de Cédula */}
                <div className="text-left space-y-1.5">
                  <label className="text-[11px] text-slate-300 font-mono uppercase tracking-wider flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-bold">
                      <CreditCard className="w-3.5 h-3.5 text-orange-400" />
                      Número de Cédula de Ciudadanía
                    </span>
                    <span className="text-[9.5px] text-orange-400 font-mono font-bold">* Obligatorio</span>
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="Escriba su número de cédula (sin puntos ni comas) *"
                    value={employeeCedula}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9]/g, '');
                      setEmployeeCedula(val);
                      // Autocompletar el nombre únicamente para su propia cédula si coincide en la lista, sin exponer ningún directorio a terceros
                      if (val.length >= 6) {
                        const matched = KNOWN_COMPANY_EMPLOYEES.find(emp => emp.cedula === val);
                        if (matched && (!employeeName || KNOWN_COMPANY_EMPLOYEES.some(x => x.name === employeeName))) {
                          setEmployeeName(matched.name);
                        }
                      }
                    }}
                    disabled={!isAccessAllowedByConfig()}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-orange-500 text-white p-3 rounded-lg text-sm outline-none transition-all font-mono"
                  />
                </div>

                {/* Nombre Completo */}
                <div className="text-left space-y-1.5">
                  <label className="text-[11px] text-slate-300 font-mono uppercase tracking-wider flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-bold">
                      <User className="w-3.5 h-3.5 text-orange-400" />
                      Nombre Completo
                    </span>
                    <span className="text-[9.5px] text-orange-400 font-mono font-bold">* Obligatorio</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Escriba sus Nombres y Apellidos completos *"
                    value={employeeName}
                    onChange={(e) => setEmployeeName(e.target.value)}
                    disabled={!isAccessAllowedByConfig()}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-orange-500 text-white p-3 rounded-lg text-sm outline-none transition-all"
                  />
                </div>
              </div>

              <button
                onClick={handleEnterCatalog}
                disabled={!isAccessAllowedByConfig() || !employeeName.trim() || !employeeCedula.trim()}
                className="w-full py-3.5 bg-orange-500 hover:bg-orange-400 disabled:bg-slate-900 disabled:text-slate-500 text-slate-950 font-bold font-mono text-xs uppercase rounded-xl shadow-[0_0_20px_rgba(249,115,22,0.15)] transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                Ingresar al Catálogo
                <ChevronRight className="w-4 h-4" />
              </button>

              <div className="pt-2 border-t border-slate-850 text-[10px] font-mono text-slate-500 leading-relaxed text-center">
                Cualquier duda o soporte por favor dirígela a:<br />
                <a href="mailto:soporteyabi@gmail.com" className="text-orange-400 hover:underline">
                  soporteyabi@gmail.com
                </a>
              </div>
            </div>
          </div>
        )}

        {/* ─── SCREEN 2: ADMIN LOGIN (v-adminLogin) ─── */}
        {activeTab === 'adminLogin' && (
          <div className="max-w-sm mx-auto py-16">
            <div className="bg-slate-900/40 border border-slate-850 p-8 rounded-xl text-center space-y-5">
              <div className="text-4xl">🔑</div>
              <div>
                <h3 className="font-mono text-sm text-orange-400 font-bold uppercase tracking-wider">Módulo Administrativo</h3>
                <p className="text-[10px] text-slate-500 font-mono uppercase mt-0.5">Control de acceso de pedidos</p>
              </div>

              <div className="space-y-1.5 text-left">
                <label className="text-xs text-slate-400 font-mono">Clave de Administración</label>
                <input
                  type="password"
                  placeholder="Contraseña *"
                  value={adminPassInput}
                  onChange={(e) => setAdminPassInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAdminVerify()}
                  className="w-full bg-slate-950 border border-slate-800 text-white p-3 rounded-lg text-xs outline-none focus:border-orange-500 transition-all font-mono"
                />
                {adminError && <div className="text-[11px] text-rose-400 font-mono pt-1">⚠️ {adminError}</div>}
              </div>

              <div className="pt-2 space-y-2">
                <button
                  onClick={handleAdminVerify}
                  className="w-full py-3 bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold font-mono text-xs uppercase rounded-lg transition-all"
                >
                  Confirmar Credencial
                </button>
                <button
                  onClick={() => setActiveTab('acceso')}
                  className="w-full py-2 bg-slate-950 text-slate-400 text-xs font-mono uppercase rounded-lg border border-slate-850 hover:bg-slate-900 transition-all"
                >
                  Cancelar
                </button>
              </div>
              <p className="text-[11px] text-slate-600 font-mono pt-2">🔑 Demo base PIN: <span className="text-slate-400">admin123</span></p>
            </div>
          </div>
        )}

        {/* ─── SCREEN 3: CATALOGO DE PRODUCTOS (v-catalog) ─── */}
        {activeTab === 'catalogo' && (
          <div className="space-y-6">
            
            {/* Catalog header with customer details and search bar */}
            <div className="bg-slate-900/40 border border-slate-850 p-5 rounded-xl flex flex-col lg:flex-row gap-4 items-center justify-between">
              
              {/* User details badge */}
              <div className="flex items-center gap-3 w-full lg:w-auto">
                <div className="w-10 h-10 bg-orange-500 text-slate-950 shrink-0 rounded-lg flex items-center justify-center font-bold font-mono">
                  {employeeName.trim().slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-slate-400 font-mono uppercase flex items-center gap-1">
                    <span>Empleado Registrado</span>
                    <span className="text-orange-500 font-bold">&middot; CC: {employeeCedula}</span>
                  </div>
                  <h4 className="text-sm font-bold text-white uppercase truncate">{employeeName}</h4>
                </div>
              </div>

              {/* Filter components */}
              <div className="flex flex-col sm:flex-row gap-3 w-full lg:w-auto lg:flex-1 lg:max-w-xl">
                <div className="relative flex-1">
                  <input
                    type="search"
                    placeholder="🔍 Buscar producto por marca o código..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 pl-9 text-xs text-slate-200 focus:border-orange-500 outline-none transition-all font-mono"
                  />
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                </div>

                {cartCount > 0 && (
                  <button
                    onClick={() => setActiveTab('carrito')}
                    className="px-4 py-2 bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold font-mono text-xs uppercase rounded-lg transition-all flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(249,115,22,0.2)] shrink-0"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    Mi Pedido ({cartCount})
                  </button>
                )}
              </div>

            </div>

            {/* Interactive Category Dropdown & Quick Selector */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-slate-900/25 border border-slate-850/60 p-4 rounded-xl">
              <div className="space-y-1">
                <span className="text-[10px] text-slate-500 font-mono uppercase tracking-wider">Filtrar por Categoría</span>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setIsCatDropdownOpen(!isCatDropdownOpen)}
                    className="w-full sm:w-64 flex items-center justify-between bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-lg px-3.5 py-2.5 text-left transition-all text-xs font-mono font-bold uppercase text-slate-200 cursor-pointer shadow-inner"
                  >
                    <span className="flex items-center gap-2">
                      <span className="text-sm select-none">{getCategoryEmoji(filterCat)}</span>
                      <span>{filterCat}</span>
                    </span>
                    <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${isCatDropdownOpen ? 'rotate-180' : 'rotate-0'}`} />
                  </button>

                  {isCatDropdownOpen && (
                    <>
                      {/* Dropdown Backdrop to catch clicks outside */}
                      <div className="fixed inset-0 z-40" onClick={() => setIsCatDropdownOpen(false)} />
                      
                      {/* Dropdown Options */}
                      <div className="absolute left-0 mt-1.5 w-full sm:w-64 bg-slate-950 border border-slate-800 hover:border-slate-750 rounded-lg shadow-2xl z-50 overflow-hidden divide-y divide-slate-900 max-h-64 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-800">
                        {categoriesList.map(cat => {
                          const isSelected = filterCat === cat;
                          return (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => {
                                setFilterCat(cat);
                                setIsCatDropdownOpen(false);
                              }}
                              className={`w-full flex items-center justify-between px-3.5 py-2.5 text-left text-xs font-mono uppercase transition-colors cursor-pointer ${
                                isSelected 
                                  ? 'bg-orange-500/10 text-orange-400 font-extrabold' 
                                  : 'text-slate-400 hover:text-white hover:bg-slate-900/60'
                              }`}
                            >
                              <span className="flex items-center gap-2">
                                <span className="text-sm select-none">{getCategoryEmoji(cat)}</span>
                                <span>{cat}</span>
                              </span>
                              {isSelected && <span className="text-orange-400 text-xs animate-pulse">●</span>}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Quick Pills (Horizontal indicators showing current filters active) */}
              <div className="flex gap-1.5 items-center overflow-x-auto max-w-full pb-1 text-[11px] font-mono text-slate-500 uppercase scrollbar-none">
                <span className="select-none shrink-0">Selección:</span>
                {categoriesList.map(cat => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFilterCat(cat)}
                    className={`px-2.5 py-1 rounded transition-all text-[10px] uppercase font-bold border shrink-0 ${
                      filterCat === cat 
                        ? 'bg-orange-500/15 text-orange-400 border-orange-500/50' 
                        : 'bg-slate-950 border-slate-850 text-slate-400 hover:text-white'
                    }`}
                  >
                    {getCategoryEmoji(cat)} {cat}
                  </button>
                ))}
              </div>
            </div>

            {/* Catalog Grouped and Collapsible (Desplegable) Sections */}
            {Object.keys(groupedProducts).length === 0 ? (
              <div className="py-20 text-center space-y-4">
                <Search className="w-12 h-12 text-slate-700 mx-auto animate-pulse" />
                <p className="text-xs font-mono text-slate-500 uppercase tracking-wider">No se encontraron productos coincidentes.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {Object.keys(groupedProducts).map(catName => {
                  const catProducts = groupedProducts[catName];
                  // Automatically expand categories if there is an active search, otherwise respect local manual toggles
                  const isExpanded = searchTerm.trim() !== '' || expandedCats[catName] !== false;
                  const catEmoji = getCategoryEmoji(catName);

                  return (
                    <div key={catName} className="bg-slate-900/20 border border-slate-850 rounded-xl overflow-hidden shadow-sm transition-all">
                      {/* Accordion Trigger Header */}
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedCats(prev => ({
                            ...prev,
                            [catName]: !isExpanded
                          }));
                        }}
                        className="w-full flex items-center justify-between p-4 bg-slate-900/40 hover:bg-slate-900/70 border-b border-slate-850 hover:border-slate-800 transition-colors text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-2xl p-2 bg-slate-950/40 rounded-lg border border-slate-800 leading-none select-none">{catEmoji}</span>
                          <div>
                            <h3 className="font-mono text-xs font-bold uppercase text-slate-200 tracking-wider">
                              {catName}
                            </h3>
                            <span className="text-[10px] text-slate-500 font-mono uppercase tracking-widest mt-0.5 block">
                              {catProducts.length} {catProducts.length === 1 ? 'producto' : 'productos'} disponible{catProducts.length === 1 ? '' : 's'}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`text-[10px] font-mono uppercase font-black tracking-widest px-3 py-1.5 rounded-lg bg-slate-950 border transition-all ${
                            isExpanded 
                              ? 'text-orange-400 border-orange-500/20 bg-orange-950/5' 
                              : 'text-slate-400 border-slate-850 hover:text-slate-200'
                          }`}>
                            {isExpanded ? 'Contraer ▲' : 'Desplegar ▼'}
                          </span>
                        </div>
                      </button>

                      {/* Accordion Content Grid (Only mounted when open to save memory and DOM footprint) */}
                      {isExpanded && (
                        <div className="p-4 bg-slate-950/10 border-t border-slate-950/40">
                          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 animate-fade-in">
                            {catProducts.map(p => {
                              const itemInCart = cart.find(ci => ci.id === p.id);
                              const priceWithIva = p.price * (1 + IVA_RATE);
                              const fallbackImage = `https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&q=80&w=300?text=${encodeURIComponent(p.name)}`;

                              const isPressed = pressedProductId === p.id;
                              return (
                                <div
                                  key={p.id}
                                  className={`group bg-slate-900/50 border rounded-xl overflow-hidden flex flex-col shadow-md transition-all duration-300 ease-out hover:-translate-y-1.5 hover:border-orange-500/60 hover:shadow-[0_18px_36px_-10px_rgba(249,115,22,0.28),0_12px_24px_rgba(0,0,0,0.65)] ${
                                    isPressed
                                      ? '-translate-y-1.5 border-orange-500/70 shadow-[0_18px_36px_-10px_rgba(249,115,22,0.38),0_12px_24px_rgba(0,0,0,0.65)]'
                                      : 'border-slate-850'
                                  }`}
                                >
                                  <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => setZoomProduct(p)}
                                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setZoomProduct(p); } }}
                                    onTouchStart={() => setPressedProductId(p.id)}
                                    onTouchEnd={() => setPressedProductId(null)}
                                    onTouchCancel={() => setPressedProductId(null)}
                                    title="Tocar o hacer clic para ver en relieve completo"
                                    className="h-52 sm:h-56 bg-gradient-to-b from-white via-slate-50 to-slate-200/95 relative overflow-hidden p-3 flex items-center justify-center cursor-zoom-in select-none"
                                  >
                                    <img
                                      src={p.image || fallbackImage}
                                      alt={p.name}
                                      className={`w-full h-full object-contain transition-all duration-300 ease-out will-change-transform drop-shadow-[0_6px_12px_rgba(15,23,42,0.22)] group-hover:scale-110 group-hover:-translate-y-1.5 group-hover:drop-shadow-[0_20px_24px_rgba(15,23,42,0.45)] group-active:scale-110 group-active:-translate-y-1.5 ${
                                        isPressed ? 'scale-110 -translate-y-1.5 drop-shadow-[0_22px_26px_rgba(249,115,22,0.42)]' : ''
                                      }`}
                                      loading="lazy"
                                    />
                                    <span className="absolute top-2 left-2 text-[10px] uppercase font-mono font-bold bg-orange-500/95 text-slate-950 px-2 py-0.5 rounded shadow-sm">
                                      {resolveCatalogCategory(p)}
                                    </span>
                                    <span className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/75 text-white border border-slate-700/70 opacity-85 group-hover:opacity-100 group-hover:bg-orange-500 group-hover:text-slate-950 group-hover:border-orange-400 transition-all shadow-sm">
                                      <ZoomIn className="w-3.5 h-3.5" />
                                    </span>
                                    {p.code && (
                                      <span className="absolute bottom-2 left-2 text-[9px] uppercase font-mono bg-slate-950/85 border border-slate-800 text-slate-200 px-1.5 py-0.5 rounded shadow-sm">
                                        Cod: {p.code}
                                      </span>
                                    )}
                                  </div>

                                  <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                                    <div>
                                      <h4 className="text-xs font-bold text-slate-100 min-h-[32px] line-clamp-2 uppercase leading-tight font-sans">
                                        {p.name}
                                      </h4>
                                      <div className="mt-1 flex items-baseline justify-between">
                                        <span className="text-[10px] font-mono text-slate-500">Sin IVA: {fmt(p.price)}</span>
                                        <span className="text-md font-extrabold font-mono text-orange-400">{fmt(priceWithIva)} <span className="text-[9px] font-normal text-slate-400 select-none">c/IVA</span></span>
                                      </div>
                                    </div>

                                    <div className="pt-2 border-t border-slate-850">
                                      {itemInCart ? (
                                        <div className="flex items-center justify-between bg-slate-950 rounded-lg p-1.5 border border-slate-850">
                                          <button
                                            type="button"
                                            onClick={() => handleUpdateQty(p.id, itemInCart.qty - 1)}
                                            className="w-8 h-8 rounded bg-rose-950/40 hover:bg-rose-900 border border-rose-900/30 text-rose-300 font-bold transition-all text-sm shrink-0 cursor-pointer"
                                          >
                                            -
                                          </button>
                                          <span className="font-mono font-bold text-xs text-white">{itemInCart.qty}</span>
                                          <button
                                            type="button"
                                            onClick={() => handleUpdateQty(p.id, itemInCart.qty + 1)}
                                            className="w-8 h-8 rounded bg-emerald-950/40 hover:bg-emerald-900 border border-emerald-900/30 text-emerald-300 font-bold transition-all text-sm shrink-0 cursor-pointer"
                                          >
                                            +
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => handleAddToCart(p)}
                                          className="w-full py-2 bg-slate-950 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-200 hover:text-white font-mono text-xs uppercase rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                                        >
                                          <ShoppingCart className="w-3.5 h-3.5 text-orange-400" />
                                          Agregar Pedido
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Active FAB footer */}
            {cartCount > 0 && (
              <div className="fixed bottom-6 right-6 z-[95] lg:hidden">
                <button
                  onClick={() => setActiveTab('carrito')}
                  className="p-4 bg-orange-500 hover:bg-orange-400 text-slate-950 font-black font-mono uppercase text-xs rounded-full shadow-[0_4px_25px_rgba(249,115,22,0.45)] flex items-center gap-2 transition-all cursor-pointer"
                >
                  <ShoppingCart className="w-5 h-5 animate-bounce" />
                  🛒 Mi Carrito ({cartCount})
                </button>
              </div>
            )}

          </div>
        )}

        {/* ─── SCREEN 4: MI CARRITO (v-cart) ─── */}
        {activeTab === 'carrito' && (
          <div className="max-w-2xl mx-auto space-y-6">
            
            <div className="flex items-center justify-between">
              <h2 className="text-md font-mono font-bold uppercase text-orange-400 flex items-center gap-2">
                <ShoppingCart className="w-5 h-5" />
                Mi Pedido Actual
              </h2>
              <button
                onClick={() => setActiveTab('catalogo')}
                className="text-xs font-mono text-slate-400 hover:text-slate-100 flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Volver al Catálogo
              </button>
            </div>

            <div className="bg-slate-900/40 border border-slate-850 rounded-xl p-5 font-mono text-xs space-y-1.5 text-slate-400">
              <div>👤 <strong>Empleado:</strong> <span className="text-white">{employeeName}</span></div>
              <div>💳 <strong>Cédula:</strong> <span className="text-white">{employeeCedula}</span></div>
              <div>🏢 <strong>Empresa:</strong> <span className="text-white">LATIN PRODUCTS S.A.S.</span></div>
              {editOrderId && <div className="text-orange-400 font-semibold uppercase">✏️ MODIFICANDO PEDIDO EXISTENTE: {editOrderId}</div>}
            </div>

            <div className="bg-slate-900/40 border border-slate-850 rounded-2xl p-6 space-y-6">
              
              {cart.length === 0 ? (
                <div className="py-12 text-center space-y-4">
                  <ShoppingCart className="w-10 h-10 text-slate-700 mx-auto" />
                  <p className="text-xs font-mono text-slate-500 uppercase tracking-wider">Tu carrito está completamente vacío.</p>
                  <button
                    onClick={() => setActiveTab('catalogo')}
                    className="px-4 py-2 bg-slate-950 hover:bg-slate-900 border border-slate-800 text-xs font-mono uppercase text-slate-300 rounded"
                  >
                    Ir a agregar productos
                  </button>
                </div>
              ) : (
                <div className="space-y-4 divide-y divide-slate-850">
                  {cart.map(item => {
                    const priceWithIva = item.price * (1 + IVA_RATE);
                    return (
                      <div key={item.id} className="flex gap-4 items-center pt-4 first:pt-0">
                        <img
                          src={item.image || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&q=80&w=100'}
                          alt={item.name}
                          className="w-14 h-14 object-cover rounded-lg bg-slate-950 shrink-0 border border-slate-850"
                        />
                        <div className="flex-1 min-w-0">
                          <h5 className="text-xs font-bold text-white truncate uppercase">{item.name}</h5>
                          <span className="text-[10px] font-mono text-slate-500 block">Cod: {item.code || '-'}</span>
                          <span className="text-[10px] font-mono text-orange-400 block mt-0.5">Precio c/IVA: {fmt(priceWithIva)}</span>
                        </div>

                        {/* Qty controller */}
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleUpdateQty(item.id, item.qty - 1)}
                            className="w-7 h-7 rounded bg-slate-950 hover:bg-slate-900 border border-slate-800 text-slate-200 text-xs font-bold shrink-0"
                          >
                            -
                          </button>
                          <span className="w-7 text-center font-mono text-xs font-bold text-white">{item.qty}</span>
                          <button
                            onClick={() => handleUpdateQty(item.id, item.qty + 1)}
                            className="w-7 h-7 rounded bg-slate-950 hover:bg-slate-900 border border-slate-800 text-slate-200 text-xs font-bold shrink-0"
                          >
                            +
                          </button>
                        </div>

                        <div className="text-right shrink-0 min-w-[90px]">
                          <span className="text-xs font-extrabold font-mono text-white">{fmt(priceWithIva * item.qty)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {cart.length > 0 && (
                <div className="pt-6 border-t border-slate-850 space-y-2.5 text-xs font-mono">
                  <div className="flex justify-between text-slate-400">
                    <span>Subtotal sin IVA:</span>
                    <span>{fmt(cartSubtotal)}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>IVA Colectivo (19%):</span>
                    <span>{fmt(cartIva)}</span>
                  </div>
                  <div className="flex justify-between text-md font-bold text-orange-400 pt-2 border-t border-slate-850/60">
                    <span className="uppercase">TOTAL NETO DEL PEDIDO:</span>
                    <span className="text-md">{fmt(cartTotal)}</span>
                  </div>
                </div>
              )}

            </div>

            {cart.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  onClick={() => setActiveTab('catalogo')}
                  className="py-3.5 bg-slate-950 text-slate-300 font-mono text-xs uppercase border border-slate-800 hover:bg-slate-900 rounded-xl transition-all"
                >
                  ← Seguir Comprando
                </button>
                <button
                  onClick={handleOpenConfirmModal}
                  className="py-3.5 bg-orange-500 hover:bg-orange-400 text-slate-950 font-black font-mono text-xs uppercase rounded-xl transition-all flex items-center justify-center gap-1.5 shadow-[0_0_20px_rgba(249,115,22,0.25)]"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Confirmar Pedido
                </button>
              </div>
            )}

            {/* Confirm Modal Overlay */}
            {showConfirmModal && (
              <div className="fixed inset-0 bg-slate-950/80 z-[999] p-4 flex items-center justify-center animate-fade-in">
                <div className="bg-slate-900 border border-slate-800 p-6 rounded-xl max-w-sm w-full space-y-5 text-center shadow-2xl">
                  <div className="w-14 h-14 bg-orange-950/40 border border-orange-500/40 text-orange-400 rounded-full flex items-center justify-center text-3xl mx-auto shadow-md">
                    🛒
                  </div>
                  <h3 className="font-mono text-sm uppercase text-orange-400 font-bold">¿Deseas enviar tu pedido?</h3>
                  <div className="bg-slate-950 p-4 rounded-lg font-mono text-xs text-left space-y-1.5 text-slate-300 border border-slate-850">
                    <div>👤 <strong>Empleado:</strong> {employeeName}</div>
                    <div className="text-orange-400">📊 <strong>Unidades:</strong> {cartCount} items</div>
                    <div className="text-md font-black pt-2 border-t border-slate-800/60 mt-1">Total a pagar: {fmt(cartTotal)}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <button
                      onClick={() => setShowConfirmModal(false)}
                      className="py-2.5 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded font-mono text-xs font-semibold text-slate-400"
                    >
                      ✕ Cancelar
                    </button>
                    <button
                      onClick={handleConfirmSubmitOrder}
                      className="py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded font-mono text-xs font-bold uppercase transition-all"
                    >
                      ✅ Continuar
                    </button>
                  </div>
                </div>
              </div>
            )}

          </div>
        )}

        {/* ─── SCREEN 5: CONFIRMACION DE EXITO (v-confirm) ─── */}
        {activeTab === 'confirmacion' && lastSubmittedOrder && (
          <div className="max-w-xl mx-auto space-y-6">
            <div className="bg-slate-900/40 border border-slate-850 rounded-2xl p-8 text-center space-y-6 print:hidden">
              <div className="mx-auto w-16 h-16 bg-emerald-950/40 border border-emerald-500/40 text-emerald-400 rounded-full flex items-center justify-center text-3xl shadow-[0_0_20px_rgba(16,185,129,0.15)]">
                🎉
              </div>
              <div>
                <h2 className="text-xl font-bold font-mono text-white uppercase">¡Pedido Confirmado!</h2>
                <p className="text-xs font-mono text-slate-400 uppercase mt-0.5">El comprobante ha sido almacenado correctamente en la nube</p>
              </div>

              {/* Order specifications */}
              <div className="bg-slate-950 border border-slate-850 rounded-xl p-5 text-left font-mono text-xs space-y-2.5 text-slate-300">
                <div className="flex justify-between border-b border-slate-850 pb-1.5 text-slate-500 text-[10px] uppercase">
                  <span>Detalle de Comprobante</span>
                  <span className="text-orange-400">Ref: {lastSubmittedOrder.id}</span>
                </div>
                <div className="flex justify-between">
                  <span>Cédula:</span>
                  <span>{lastSubmittedOrder.cedula}</span>
                </div>
                <div className="flex justify-between">
                  <span>Empleado:</span>
                  <span>{lastSubmittedOrder.employee}</span>
                </div>
                <div className="flex justify-between">
                  <span>Fecha de Emisión:</span>
                  <span>{lastSubmittedOrder.date}</span>
                </div>
                <div className="flex justify-between text-orange-400">
                  <span>Items Solicitados:</span>
                  <span>{lastSubmittedOrder.items.reduce((acc, it) => acc + it.qty, 0)} unidades</span>
                </div>
                <div className="flex justify-between font-bold pt-2 border-t border-slate-850 text-white">
                  <span>Total Neto Pagado (con IVA):</span>
                  <span className="text-slate-100">{fmt(lastSubmittedOrder.total)}</span>
                </div>
              </div>

              {/* Interaction controllers */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => setPrintChoiceOrder(lastSubmittedOrder)}
                  className="py-3 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded-lg text-white font-mono text-xs uppercase transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-orange-400" />
                  Imprimir / Guardar
                </button>
                <button
                  type="button"
                  disabled={isGeneratingPng}
                  onClick={() => downloadOrderReceiptPng(lastSubmittedOrder)}
                  className="py-3 bg-sky-950/50 hover:bg-sky-900/50 border border-sky-500/40 rounded-lg text-sky-300 font-mono text-xs uppercase transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                  {isGeneratingPng ? 'Generando...' : 'Guardar en PNG'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (lastSubmittedOrder) {
                      const ticketText = `============================================================
            LATIN PRODUCTS S.A.S.
        NIT: 800.225.074-3 / Pedidos de Empleados
============================================================
COMPROBANTE OFICIAL DE PEDIDO
============================================================
Referencia Pedido:  ${lastSubmittedOrder.id}
Fecha de Emisión:   ${lastSubmittedOrder.date}
Cédula Empleado:    ${lastSubmittedOrder.cedula}
Nombre Empleado:    ${lastSubmittedOrder.employee.toUpperCase()}
============================================================
ITEMS SOLICITADOS:
------------------------------------------------------------
${lastSubmittedOrder.items.map(it => `• ${it.name} (Cod: ${it.code || 'N/A'})
  Cantidad: ${it.qty} unidades | Unitario: ${fmt(it.price * 1.19)} | Subtotal: ${fmt(it.price * 1.19 * it.qty)}`).join('\n\n')}
============================================================
RESUMEN GENERAL:
------------------------------------------------------------
Subtotal Sin IVA:   ${fmt(lastSubmittedOrder.subtotal)}
IVA Colectado (19%):${fmt(lastSubmittedOrder.iva)}
------------------------------------------------------------
TOTAL PAGAR:        ${fmt(lastSubmittedOrder.total)}
============================================================
  ¡Gracias por registrar tu pedido en LATIN PRODUCTS S.A.S. (SISTEMALOG)!
  El comprobante ya fue almacenado de forma segura en la
  nube y está programado para procesamiento inmediato.
============================================================`;
                      const blob = new Blob([ticketText], { type: 'text/plain;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = url;
                      link.download = `pedido_empleado_${lastSubmittedOrder.id}.txt`;
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      URL.revokeObjectURL(url);
                      triggerToast("¡Comprobante descargado con éxito!", "success");
                    }
                  }}
                  className="py-3 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded-lg text-emerald-400 font-mono text-xs uppercase transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Descargar Ticket
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('catalogo')}
                  className="py-3 bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold font-mono text-xs uppercase rounded-lg transition-all cursor-pointer"
                >
                  Hacer otro Pedido
                </button>
              </div>
            </div>

          </div>
        )}

        {/* ─── SCREEN 6: TAB PRINCIPAL ADMINISTRADOR (v-admin) ─── */}
        {activeTab === 'admin' && (
          <div className="space-y-6">
            
            {/* Admin Stats bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-slate-900/40 border border-slate-850 p-4 rounded-xl text-center shadow-sm">
                <div className="text-2xl mb-1">📦</div>
                <div className="text-xl font-extrabold font-mono text-white">{statsAggregate.activeCount}</div>
                <div className="text-[10px] text-slate-500 font-mono uppercase tracking-wider mt-0.5">Productos Activos</div>
              </div>

              <div className="bg-slate-900/40 border border-slate-850 p-4 rounded-xl text-center shadow-sm">
                <div className="text-2xl mb-1">📋</div>
                <div className="text-xl font-extrabold font-mono text-white">{statsAggregate.ordersCount}</div>
                <div className="text-[10px] text-slate-500 font-mono uppercase tracking-wider mt-0.5">Pedidos Recibidos</div>
              </div>

              <div className="bg-slate-900/40 border border-slate-850 p-4 rounded-xl text-center shadow-sm">
                <div className="text-2xl mb-1">💰</div>
                <div className="text-xl font-extrabold font-mono text-orange-400">{fmt(statsAggregate.salesVal)}</div>
                <div className="text-[10px] text-slate-500 font-mono uppercase tracking-wider mt-0.5">Ventas Acumuladas</div>
              </div>
            </div>

            {/* Sub-Tabs panel selector */}
            <div className="flex gap-2 overflow-x-auto pb-1 border-b border-slate-850">
              <button
                key="tab-admin-config"
                onClick={() => setAdminSubTab('config')}
                className={`py-2 px-4 rounded-t-lg font-mono text-xs font-bold uppercase whitespace-nowrap border-b-2 transition-all ${
                  adminSubTab === 'config' ? 'border-orange-500 text-orange-400' : 'border-transparent text-slate-500 hover:text-slate-300'
                }`}
              >
                🔧 Acceso & Seguridad
              </button>
              <button
                key="tab-admin-products"
                onClick={() => setAdminSubTab('products')}
                className={`py-2 px-4 rounded-t-lg font-mono text-xs font-bold uppercase whitespace-nowrap border-b-2 transition-all ${
                  adminSubTab === 'products' ? 'border-orange-500 text-orange-400' : 'border-transparent text-slate-500 hover:text-slate-300'
                }`}
              >
                📦 Catálogo CRUD
              </button>
              <button
                key="tab-admin-orders"
                onClick={() => setAdminSubTab('orders')}
                className={`py-2 px-4 rounded-t-lg font-mono text-xs font-bold uppercase whitespace-nowrap border-b-2 transition-all ${
                  adminSubTab === 'orders' ? 'border-orange-500 text-orange-400' : 'border-transparent text-slate-500 hover:text-slate-300'
                }`}
              >
                📋 Pedidos ({orders.length})
              </button>
              <button
                key="tab-admin-reports"
                onClick={() => setAdminSubTab('reports')}
                className={`py-2 px-4 rounded-t-lg font-mono text-xs font-bold uppercase whitespace-nowrap border-b-2 transition-all ${
                  adminSubTab === 'reports' ? 'border-orange-500 text-orange-400' : 'border-transparent text-slate-500 hover:text-slate-300'
                }`}
              >
                📊 Reportes Avanzados
              </button>
            </div>

            {/* ── SUB-TAB: CONFIG ── */}
            {adminSubTab === 'config' && (
              <div className="max-w-xl mx-auto bg-slate-900/40 p-6 rounded-xl border border-slate-850 space-y-6">
                <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-orange-400">Líneas de Control de Acceso y Fechas</h3>

                <div className="space-y-4">

                  {/* Link Exclusivo para Empleados */}
                  <div className="bg-orange-950/20 border border-orange-500/25 p-4 rounded-xl space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-base text-orange-400">🔗</span>
                        <div className="text-xs font-mono font-bold uppercase text-orange-400">Enlace Exclusivo para Pedidos de Empleados</div>
                      </div>
                      <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded font-mono font-bold">
                        SIN CONTRASEÑA
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-400 font-mono leading-relaxed uppercase">
                      Comparte este enlace directo con tus trabajadores. Entran directamente al registro de pedidos y catálogo sin pedirles clave de acceso ni inicio de sesión en el ERP.
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={typeof window !== 'undefined' ? `${window.location.origin}/?seccion=pedidos` : ""}
                        className="flex-1 bg-slate-950 border border-slate-850 p-2 rounded text-xs font-mono text-orange-300 outline-none select-all"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof window !== 'undefined') {
                            const link = `${window.location.origin}/?seccion=pedidos`;
                            navigator.clipboard.writeText(link);
                            triggerToast("¡Enlace copiado al portapapeles!", "success");
                          }
                        }}
                        className="px-3 py-1.5 bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-mono font-bold uppercase rounded transition-all whitespace-nowrap cursor-pointer shadow-sm"
                      >
                        📋 Copiar
                      </button>
                    </div>

                    {/* Shortcuts: WhatsApp & Test */}
                    <div className="flex items-center gap-2 pt-1 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof window !== 'undefined') {
                            const link = `${window.location.origin}/?seccion=pedidos`;
                            const msg = encodeURIComponent(`Hola equipo SISTEMALOG! Aquí está el enlace directo para registrar sus pedidos de empleados: ${link}`);
                            window.open(`https://api.whatsapp.com/send?text=${msg}`, '_blank');
                          }
                        }}
                        className="px-3 py-1.5 bg-[#25D366]/15 hover:bg-[#25D366]/25 border border-[#25D366]/40 text-[#25D366] text-[11px] font-mono font-bold uppercase rounded flex items-center gap-1.5 transition-all cursor-pointer"
                      >
                        <span>💬</span>
                        <span>Enviar por WhatsApp</span>
                      </button>

                      <a
                        href="/?seccion=pedidos"
                        target="_blank"
                        rel="noreferrer"
                        className="px-3 py-1.5 bg-slate-900 hover:bg-slate-850 border border-slate-750 text-slate-300 text-[11px] font-mono font-bold uppercase rounded flex items-center gap-1.5 transition-all"
                      >
                        <span>↗️</span>
                        <span>Abrir Link en Nueva Pestaña</span>
                      </a>
                    </div>
                  </div>
                  
                  {/* Gate toggle switch */}
                  <div className="flex items-center justify-between p-4 bg-slate-950 border border-slate-850 rounded-xl">
                    <div>
                      <div className="text-xs font-mono font-bold uppercase text-white">Estado de Apertura</div>
                      <div className="text-[10px] text-slate-500 font-mono mt-0.5">Invalida o habilita accesos manuales</div>
                    </div>
                    <button
                      onClick={() => setConfig({ ...config, open: !config.open })}
                      className={`px-4 py-2 text-xs font-mono font-bold uppercase rounded-md transition-all ${
                        config.open 
                          ? 'bg-emerald-500 text-slate-950' 
                          : 'bg-rose-500/10 text-rose-400 border border-rose-500/30'
                      }`}
                    >
                      {config.open ? 'Buzón Abierto ✅' : 'Buzón Cerrado 🔒'}
                    </button>
                  </div>

                  {/* Range limits */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs text-slate-400 font-mono">📅 Fecha de Lanzamiento / Apertura</label>
                      <input
                        type="datetime-local"
                        value={config.openDate || ''}
                        onChange={(e) => setConfig({ ...config, openDate: e.target.value })}
                        className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-slate-200 outline-none focus:border-orange-500 font-mono"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs text-slate-400 font-mono">📅 Fecha de Cierre Automático</label>
                      <input
                        type="datetime-local"
                        value={config.closeDate || ''}
                        onChange={(e) => setConfig({ ...config, closeDate: e.target.value })}
                        className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-slate-200 outline-none focus:border-orange-500 font-mono"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-slate-400 font-mono">💬 Mensaje de Advertencia para Empleados</label>
                    <input
                      type="text"
                      value={config.msg}
                      onChange={(e) => setConfig({ ...config, msg: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-slate-200 outline-none focus:border-orange-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-slate-400 font-mono">🔑 Clave Administrador</label>
                    <input
                      type="text"
                      placeholder="Dejar vacía para conservar original"
                      value={config.pass}
                      onChange={(e) => setConfig({ ...config, pass: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-slate-200 outline-none focus:border-orange-500 font-mono"
                    />
                  </div>

                  <div className="pt-4 border-t border-slate-850">
                    <button
                      onClick={handleSaveConfig}
                      className="w-full py-3 bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold font-mono text-xs uppercase rounded-lg shadow-sm transition-all"
                    >
                      💾 Guardar Configuración
                    </button>
                  </div>

                </div>
              </div>
            )}

            {/* ── SUB-TAB: CATALÓGO CRUD ── */}
            {adminSubTab === 'products' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                
                {/* Product form creator */}
                <div className="lg:col-span-4 bg-slate-900/40 p-5 rounded-xl border border-slate-850 space-y-4">
                  <div className="border-b border-slate-850 pb-2 flex justify-between items-center">
                    <h4 className="text-xs font-mono font-bold uppercase text-orange-400">
                      {pId ? '✏️ Editar Producto' : '➕ Crear Nuevo Producto'}
                    </h4>
                    {(pId || pCode || pName) && (
                      <button onClick={handleResetProdForm} className="text-[10px] font-mono hover:text-orange-400 uppercase underline text-slate-500">
                        Limpiar
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] text-slate-400 font-mono">Código (Obligatorio, Ej: REF-01)</label>
                    <input
                      type="text"
                      value={pCode}
                      onChange={(e) => setPCode(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-white outline-none uppercase font-mono"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] text-slate-400 font-mono">EAN / Código de Barras</label>
                      <button
                        type="button"
                        onClick={() => setPEan(buildStandardEan13(pId || Date.now(), pCode))}
                        className="text-[10px] font-mono text-orange-400 hover:text-orange-300 underline cursor-pointer"
                      >
                        Auto-generar EAN-13
                      </button>
                    </div>
                    <input
                      type="text"
                      maxLength={14}
                      placeholder={`Ej: 7701008800101 (Auto: ${buildStandardEan13(pId || Date.now(), pCode)})`}
                      value={pEan}
                      onChange={(e) => setPEan(e.target.value.replace(/[^0-9A-Za-z-]/g, '').slice(0, 14))}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-white outline-none font-mono"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] text-slate-400 font-mono">Nombre de Producto</label>
                    <input
                      type="text"
                      value={pName}
                      onChange={(e) => setPName(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-white outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] text-slate-400 font-mono">Precio Base sin IVA</label>
                    <input
                      type="number"
                      value={pPrice || ''}
                      onChange={(e) => setPPrice(parseFloat(e.target.value) || 0)}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-white outline-none font-mono"
                    />
                    {pPrice > 0 && (
                      <p className="text-[10px] font-mono text-slate-500 mt-1">
                        Con IVA 19%: <strong className="text-orange-400">{fmt(pPrice * (1 + IVA_RATE))}</strong>
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] text-slate-400 font-mono">Categoría</label>
                    <input
                      type="text"
                      list="pedidos-categories-list"
                      placeholder="Ej: Detergentes, Jabones, Limpiapisos..."
                      value={pCat}
                      onChange={(e) => setPCat(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-white outline-none"
                    />
                    <datalist id="pedidos-categories-list">
                      {ORDERED_CATALOG_CATEGORIES.map(c => (
                        <option key={c} value={c} />
                      ))}
                      <option value="Otros" />
                    </datalist>
                  </div>

                  {/* Image Loader with Drag and Drop Support */}
                  <div className="space-y-2 border-t border-slate-850 pt-3">
                    <label className="text-[11px] text-slate-400 font-mono block">Imagen del Producto</label>
                    
                    {/* Drag and Drop Zone */}
                    <div 
                      onDragOver={handleDragOver}
                      onDragLeave={handleDragLeave}
                      onDrop={handleDrop}
                      className={`relative border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-all ${
                        isDragging 
                          ? 'border-orange-500 bg-orange-950/20' 
                          : 'border-slate-800 hover:border-slate-700 bg-slate-950/40 hover:bg-slate-900/10'
                      }`}
                    >
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleFileChange}
                        className="hidden"
                        id="product-image-upload"
                      />
                      <label htmlFor="product-image-upload" className="cursor-pointer block space-y-2">
                        <div className="text-2xl">📸</div>
                        <div className="text-xs text-slate-300 font-mono">
                          {isDragging ? '¡Suelte la imagen aquí!' : 'Arrastre y suelte una imagen aquí'}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">o haga clic para buscar en su dispositivo</div>
                      </label>
                    </div>

                    <div className="text-[10px] text-slate-500 font-mono text-center">— o ingrese la dirección URL de la imagen —</div>
                    <input
                      type="url"
                      placeholder="Dirección o enlace de la imagen (https://...)"
                      value={pImg}
                      onChange={(e) => {
                        setPImg(e.target.value);
                        setLocalImgFile(null);
                      }}
                      className="w-full bg-slate-950 border border-slate-850 p-2.5 rounded text-xs text-slate-300 outline-none"
                    />
                  </div>

                  {(localImgFile || pImg) && (
                    <div className="border border-slate-850 rounded-lg overflow-hidden shrink-0 relative group">
                      <img
                        src={localImgFile || pImg}
                        alt="previsualización"
                        className="w-full h-24 object-cover"
                      />
                      <button 
                        onClick={() => {
                          setLocalImgFile(null);
                          setPImg('');
                        }}
                        className="absolute top-1 right-1 bg-slate-950/80 hover:bg-rose-950 hover:text-rose-400 p-1 rounded-md text-[9px] font-mono text-slate-400 border border-slate-850 transition-all uppercase"
                      >
                        Remover
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-2">
                    <input
                      type="checkbox"
                      id="pActive"
                      checked={pActive}
                      onChange={(e) => setPActive(e.target.checked)}
                      className="rounded bg-slate-950 border-slate-850 w-4 h-4 text-orange-500"
                    />
                    <label htmlFor="pActive" className="text-xs text-slate-300 font-mono select-none">Habilitado para Empleados</label>
                  </div>

                  <button
                    onClick={handleSaveProduct}
                    className="w-full py-2.5 bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold font-mono text-xs uppercase rounded-lg shadow transition-all"
                  >
                    💾 Guardar Producto
                  </button>
                </div>

                {/* Catalog Index layout list */}
                <div className="lg:col-span-8 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-2 border-b border-slate-850 gap-2">
                    <div className="text-xs font-mono uppercase text-slate-500">
                      Productos Registrados ({products.length})
                    </div>
                  </div>

                  {/* Filtering and items per page selector */}
                  <div className="flex flex-col md:flex-row items-center gap-3 bg-slate-950/45 p-3.5 border border-slate-850 rounded-lg">
                    <div className="flex items-center gap-2 flex-1 w-full">
                      <Search className="w-4 h-4 text-orange-400" />
                      <input
                        type="text"
                        placeholder="Buscar por SKU, descripción comercial o categoría..."
                        value={adminProductSearch}
                        onChange={(e) => {
                          setAdminProductSearch(e.target.value);
                          setAdminProductPage(1);
                        }}
                        className="flex-1 bg-transparent text-slate-200 text-xs font-mono outline-none placeholder-slate-600"
                      />
                    </div>
                    
                    <div className="flex items-center gap-2 text-slate-400 text-xs font-mono shrink-0 w-full md:w-auto justify-end border-t md:border-t-0 border-slate-850 pt-2 md:pt-0">
                      <span className="text-slate-400">Mostrar por página:</span>
                      <select
                        value={adminProductItemsPerPage}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setAdminProductItemsPerPage(val);
                          setAdminProductPage(1);
                          try {
                            localStorage.setItem('admin_product_items_per_page', String(val));
                          } catch (err) {
                            console.error(err);
                          }
                        }}
                        className="bg-slate-950 border border-slate-800 text-slate-200 text-xs font-mono rounded h-8 px-2 outline-none focus:border-orange-500 cursor-pointer"
                      >
                        <option value={5}>5 ítems</option>
                        <option value={7}>7 ítems</option>
                        <option value={10}>10 ítems</option>
                        <option value={15}>15 ítems</option>
                        <option value={20}>20 ítems</option>
                        <option value={50}>50 ítems</option>
                        <option value={999999}>Todos</option>
                      </select>
                    </div>
                  </div>

                  {/* Products Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {(Array.isArray(paginatedAdminProducts) ? paginatedAdminProducts : []).map(p => {
                      const imageAddress = p.image || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&q=80&w=200';
                      return (
                        <div key={p.id} className={`bg-slate-900/40 border border-slate-850 rounded-lg p-3 flex gap-3 items-center hover:border-slate-850 ${!p.active ? 'opacity-55' : ''}`}>
                          <img
                            src={imageAddress}
                            alt={p.name}
                            className="w-12 h-12 object-cover rounded bg-slate-950 border border-slate-850"
                          />
                          <div className="flex-1 min-w-0 font-mono text-[11px]">
                            <span className="text-slate-500 block">
                              {p.code ? `#${p.code}` : ''}
                              {p.code ? ' · ' : ''}
                              EAN: {resolveDisplayEan(p, products)}
                            </span>
                            <h5 className="font-sans font-bold text-slate-100 truncate uppercase">{p.name}</h5>
                            <span className="text-orange-400 block font-semibold mt-0.5">{fmt(p.price)} (c/IVA: {fmt(p.price * (1 + IVA_RATE))})</span>
                            <span className="text-slate-500 text-[10px] uppercase block mt-0.5">Cat: {resolveCatalogCategory(p)}</span>
                          </div>

                          {/* Quick Actions */}
                          <div className="flex flex-col gap-1.5 shrink-0">
                            <button
                              onClick={() => handleEditProduct(p)}
                              className="p-1 px-2.5 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded text-sky-400 hover:text-sky-300 text-[10px] font-mono flex items-center gap-1 uppercase"
                            >
                              <Edit2 className="w-3 h-3" />
                              Edit
                            </button>
                            <button
                              onClick={() => handleDeleteProduct(p.id)}
                              className="p-1 px-2.5 bg-slate-950 hover:bg-red-950/40 border border-slate-800 rounded text-rose-500 hover:text-rose-400 text-[10px] font-mono flex items-center gap-1 uppercase"
                            >
                              <Trash2 className="w-3 h-3" />
                              Del
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Empty State */}
                  {filteredAdminProducts.length === 0 && (
                    <div className="py-12 text-center text-slate-500 font-mono text-xs uppercase border border-dashed border-slate-850 rounded-lg">
                      No se encontraron productos registrados que coincidan con la búsqueda.
                    </div>
                  )}

                  {/* Pagination navigation controls */}
                  {filteredAdminProducts.length > 0 && (
                    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-850 pt-4 font-mono text-xs">
                      <span className="text-slate-400">
                        Mostrando {paginatedAdminProducts.length} items de {filteredAdminProducts.length} totales registrados
                      </span>
                      {totalAdminProductPages > 1 && (
                        <div className="flex items-center gap-2">
                          <button
                            disabled={adminProductPage === 1}
                            onClick={() => setAdminProductPage(prev => Math.max(1, prev - 1))}
                            className="bg-slate-950 hover:bg-slate-900 disabled:opacity-40 text-slate-300 px-3 py-1.5 h-8 font-bold border border-slate-800 rounded transition-all cursor-pointer"
                          >
                            ATRÁS
                          </button>
                          <span className="text-slate-300 font-bold bg-[#040814] h-8 px-4 flex items-center rounded border border-slate-850">
                            PÁGINA {adminProductPage} / {totalAdminProductPages}
                          </span>
                          <button
                            disabled={adminProductPage === totalAdminProductPages}
                            onClick={() => setAdminProductPage(prev => Math.min(totalAdminProductPages, prev + 1))}
                            className="bg-slate-950 hover:bg-slate-900 disabled:opacity-40 text-slate-300 px-3 py-1.5 h-8 font-bold border border-slate-800 rounded transition-all cursor-pointer"
                          >
                            SIGUIENTE
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

              </div>
            )}

            {/* ── SUB-TAB: PEDIDOS CONTROL ── */}
            {adminSubTab === 'orders' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-4 pb-2 border-b border-slate-850">
                  <span className="text-xs font-mono uppercase text-slate-500">Historial general de registros ({orders.length})</span>
                  <button
                    onClick={() => handleExportExcel('orders')}
                    className="px-3.5 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-mono font-bold uppercase rounded-md transition-all flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Exportar Excel
                  </button>
                </div>

                {orders.length === 0 ? (
                  <div className="py-20 text-center space-y-4 border border-dashed border-slate-850 rounded-xl">
                    <ClipboardList className="w-12 h-12 text-slate-700 mx-auto" />
                    <p className="text-xs font-mono text-slate-500 uppercase">Aún no se han recibido pedidos en la nube.</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {(Array.isArray(orders) ? orders : []).map(o => (
                      <div key={o.id} className="bg-slate-900/40 border border-slate-850 rounded-xl p-5 space-y-4 shadow">
                        
                        <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 pb-3 border-b border-slate-850">
                          <div>
                            <span className="text-[10px] uppercase font-mono bg-orange-500 text-slate-950 px-2.5 py-0.5 rounded font-bold">
                              Reg: {o.id}
                            </span>
                            <h4 className="text-xs font-bold text-white mt-1.5 uppercase flex items-center gap-1.5">
                              <span>👤 {o.employee}</span>
                              <span className="text-slate-500 font-mono font-normal"> &middot; CC: {o.cedula || 'N/A'}</span>
                            </h4>
                            <span className="text-[11px] font-mono text-slate-400 block mt-0.5">📅 Fecha: {o.date}</span>
                          </div>

                          <div className="text-left sm:text-right shrink-0">
                            <span className="text-lg font-mono font-extrabold text-white block">{fmt(o.total)}</span>
                            <div className="flex gap-2 mt-2 justify-start sm:justify-end">
                              <button
                                onClick={() => handlePrintAdminOrder(o)}
                                className="px-3 py-1 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded font-mono text-[10px] text-orange-400 uppercase flex items-center gap-1"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                Imprimir
                              </button>
                              <button
                                onClick={() => handleEditOrderBackToCart(o)}
                                className="px-3 py-1 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded font-mono text-[10px] text-sky-400 uppercase"
                              >
                                Editar Pedido
                              </button>
                              <button
                                onClick={() => handleDeleteOrder(o.id)}
                                className="px-3 py-1 bg-slate-950 hover:bg-rose-950/20 border border-slate-800 rounded font-mono text-[10px] text-rose-400 uppercase"
                              >
                                Eliminar
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* List details */}
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse font-mono text-[11px]">
                            <thead>
                              <tr className="border-b border-slate-850 text-slate-400 uppercase">
                                <th className="py-1">Cod</th>
                                <th className="py-1">Producto</th>
                                <th className="py-1">Cat.</th>
                                <th className="py-1 text-center">Cant.</th>
                                <th className="py-1 text-right">Individual</th>
                                <th className="py-1 text-right">Total</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-850/40 text-slate-200">
                              {(o && Array.isArray(o.items) ? o.items : []).map(it => {
                                const priceWithIva = (it?.price || 0) * (1 + IVA_RATE);
                                return (
                                  <tr key={it.id}>
                                    <td className="py-2 text-slate-500">#{it.code || '-'}</td>
                                    <td className="py-2 uppercase font-sans font-semibold">{it.name}</td>
                                    <td className="py-2 text-slate-500 uppercase">{it.category || '-'}</td>
                                    <td className="py-2 text-center text-white font-bold">{it.qty}</td>
                                    <td className="py-2 text-right">{fmt(priceWithIva)}</td>
                                    <td className="py-2 text-right text-orange-400 font-bold">{fmt(priceWithIva * it.qty)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        <div className="pt-2 border-t border-slate-850/60 font-mono text-[11px] text-right text-slate-450 space-x-4">
                          <span>Subtotal: {fmt(o.subtotal)}</span>/
                          <span>IVA: {fmt(o.iva)}</span>/
                          <span className="text-orange-400 font-black">Total Neto: {fmt(o.total)}</span>
                        </div>

                      </div>
                    ))}
                  </div>
                )}

              </div>
            )}

            {/* ── SUB-TAB: REPORTES DETALLADOS ── */}
            {adminSubTab === 'reports' && (
              <div className="space-y-6">
                
                {/* Reports Navigation selection header */}
                <div className="bg-slate-900/40 border border-slate-850 p-4 rounded-xl flex flex-wrap gap-4 items-center justify-between">
                  <div className="flex flex-wrap gap-1 bg-slate-950 p-1 border border-slate-850 rounded">
                    <button
                      onClick={() => setReportType('month')}
                      className={`px-3 py-1.5 rounded font-mono text-[11px] font-bold uppercase transition-all ${
                        reportType === 'month' ? 'bg-orange-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      📅 Resumen Mensual
                    </button>
                    <button
                      onClick={() => setReportType('product')}
                      className={`px-3 py-1.5 rounded font-mono text-[11px] font-bold uppercase transition-all ${
                        reportType === 'product' ? 'bg-orange-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      📦 Por Productos
                    </button>
                    <button
                      onClick={() => setReportType('employee')}
                      className={`px-3 py-1.5 rounded font-mono text-[11px] font-bold uppercase transition-all ${
                        reportType === 'employee' ? 'bg-orange-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      👥 Por Empleados
                    </button>
                    <button
                      onClick={() => setReportType('detailed')}
                      className={`px-3 py-1.5 rounded font-mono text-[11px] font-bold uppercase transition-all ${
                        reportType === 'detailed' ? 'bg-orange-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      📊 Todo Detallado
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    <select
                      value={repMonthFilter}
                      onChange={(e) => {
                        setRepMonthFilter(e.target.value);
                        setRepEmpFilter('all');
                        setRepProdFilter('all');
                      }}
                      className="bg-slate-950 border border-slate-800 text-orange-400 p-2 rounded text-xs outline-none font-mono"
                    >
                      <option value="all">📅 Todos los Meses</option>
                      {uniqueMonthsOfOrders.map(m => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Sub-Filters selector (Shown for monthly target filtering) */}
                {repMonthFilter !== 'all' && reportType === 'month' && (
                  <div className="bg-slate-900/40 p-4 border border-slate-850 rounded-lg flex flex-wrap gap-4 items-center font-mono text-xs text-slate-300">
                    
                    <div className="flex flex-col gap-1">
                      <span>Modo Vista</span>
                      <select
                        value={repViewMode}
                        onChange={(e) => setRepViewMode(e.target.value as 'detailed' | 'summary')}
                        className="bg-slate-950 border border-slate-800 p-2 rounded text-xs text-orange-400 outline-none"
                      >
                        <option value="detailed">📋 Vista Detallada (Empleado)</option>
                        <option value="summary">📊 Vista Resumida (Marca/Producto)</option>
                      </select>
                    </div>

                    <div className="flex flex-col gap-1">
                      <span>Filtrar Empleado</span>
                      <select
                        value={repEmpFilter}
                        onChange={(e) => setRepEmpFilter(e.target.value)}
                        className="bg-slate-950 border border-slate-800 p-2 rounded text-xs outline-none"
                      >
                        <option value="all">👤 Todos los Empleados</option>
                        {distinctEmployeesList.map(emp => (
                          <option key={emp} value={emp}>{emp}</option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-col gap-1">
                      <span>Filtrar Producto</span>
                      <select
                        value={repProdFilter}
                        onChange={(e) => setRepProdFilter(e.target.value)}
                        className="bg-slate-950 border border-slate-800 p-2 rounded text-xs outline-none"
                      >
                        <option value="all">📦 Todos los Productos</option>
                        {distinctProductsList.map(p => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </div>

                    <button
                      onClick={() => {
                        setRepEmpFilter('all');
                        setRepProdFilter('all');
                      }}
                      className="px-3 py-2 bg-slate-950 hover:bg-slate-850 rounded border border-slate-800 text-[11px] self-end"
                    >
                      Restablecer Filtros
                    </button>
                  </div>
                )}

                {/* Render report contents based on selection */}
                {processedReportRecords.length === 0 ? (
                  <div className="py-20 text-center space-y-4 border border-dashed border-slate-850 rounded-xl">
                    <ClipboardList className="w-12 h-12 text-slate-700 mx-auto animate-pulse" />
                    <p className="text-xs font-mono text-slate-500 uppercase">Sin resultados en este lapso temporal.</p>
                  </div>
                ) : (
                  <div className="bg-slate-900/40 p-6 border border-slate-850 rounded-xl space-y-4">
                    <div className="flex justify-between items-center pb-2 border-b border-slate-850 flex-wrap gap-3">
                      <div>
                        <h4 className="text-xs font-mono font-bold text-white uppercase tracking-wider">
                          {reportType === 'month' ? `Reporte Agrupado - ${repMonthFilter}` : reportType === 'product' ? 'Inventario de Unidades Solicitadas' : reportType === 'employee' ? 'Desglose Consolidado por Persona' : 'Padrón Todo Detallado de Negocios'}
                        </h4>
                        <span className="text-[10px] font-mono text-slate-500 uppercase mt-0.5">Filas encontradas: {processedReportRecords.length} transacciones</span>
                      </div>
                      
                      <div className="flex gap-2">
                        <button
                          onClick={handlePrintReport}
                          className="px-3.5 py-1.5 bg-slate-950 border border-slate-800 hover:border-slate-700 text-slate-300 text-xs font-mono font-bold uppercase rounded-md transition-all flex items-center gap-1.5"
                        >
                          <Printer className="w-4 h-4" />
                          Imprimir Reporte
                        </button>
                        <button
                          onClick={() => handleExportExcel(reportType)}
                          className="px-3.5 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-mono font-bold uppercase rounded-md transition-all flex items-center gap-1.5"
                        >
                          <Download className="w-4 h-4" />
                          Exportar Excel
                        </button>
                      </div>
                    </div>

                    {/* Table spreadsheets rendering */}
                    <div className="overflow-x-auto border border-slate-850 rounded">
                      <table className="w-full text-left font-mono text-xs border-collapse">
                        
                        {/* VIEW 1: MONTHLY SUMMARY */}
                        {reportType === 'month' && repMonthFilter !== 'all' && repViewMode === 'summary' && (
                          <>
                            <thead>
                              <tr className="bg-slate-950 text-slate-400 uppercase">
                                <th className="p-3 border-r border-slate-850">Cód</th>
                                <th className="p-3 border-r border-slate-850">Producto</th>
                                <th className="p-3 border-r border-slate-850">Categoría</th>
                                <th className="p-3 text-center border-r border-slate-850">Cant. Vendida</th>
                                <th className="p-3 text-right border-r border-slate-850">Precio Base</th>
                                <th className="p-3 text-right">Total c/IVA</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-850/50">
                              {(() => {
                                const productsTallied = Object.values(reportsAggregateByProduct) as { code: string; name: string; qty: number; total: number }[];
                                const totalQty = productsTallied.reduce((acc, p) => acc + p.qty, 0);
                                const grandTotal = productsTallied.reduce((acc, p) => acc + p.total, 0);

                                return (
                                  <>
                                    {productsTallied.map(p => (
                                      <tr key={p.name} className="hover:bg-slate-850/20">
                                        <td className="p-3 border-r border-slate-850 text-slate-500">#{p.code || ''}</td>
                                        <td className="p-3 border-r border-slate-850 uppercase text-slate-200">{p.name}</td>
                                        <td className="p-3 border-r border-slate-850 text-slate-400 uppercase">{(p.code || '').split('-')[0] || 'Gen'}</td>
                                        <td className="p-3 text-center border-r border-slate-850 text-white font-bold">{p.qty}</td>
                                        <td className="p-3 text-right border-r border-slate-850 text-slate-400">{fmt(p.qty > 0 ? (p.total / p.qty / (1 + IVA_RATE)) : 0)}</td>
                                        <td className="p-3 text-right font-bold text-orange-400">{fmt(p.total)}</td>
                                      </tr>
                                    ))}
                                    <tr className="bg-slate-950 font-bold text-white">
                                      <td colSpan={3} className="p-3 border-r border-slate-850 uppercase text-right">Total Consolidado Mensual</td>
                                      <td className="p-3 text-center border-r border-slate-850 text-emerald-400 text-sm">{totalQty} u</td>
                                      <td className="p-3 border-r border-slate-850"></td>
                                      <td className="p-3 text-right text-sm text-orange-400">{fmt(grandTotal)}</td>
                                    </tr>
                                  </>
                                );
                              })()}
                            </tbody>
                          </>
                        )}

                        {/* VIEW 2: PRODUCT AUDITING */}
                        {reportType === 'product' && (
                          <>
                            <thead>
                              <tr className="bg-slate-950 text-slate-400 uppercase">
                                <th className="p-3 border-r border-slate-850">Cód</th>
                                <th className="p-3 border-r border-slate-850">Nombre del Producto</th>
                                <th className="p-3 text-center border-r border-slate-850">Unidades Pedidas</th>
                                <th className="p-3 text-right">Venta Total c/IVA</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-850/50">
                              {(Object.values(reportsAggregateByProduct) as { code: string; name: string; qty: number; total: number }[]).sort((a, b) => b.qty - a.qty).map((p) => (
                                <tr key={p.name} className="hover:bg-slate-850/20">
                                  <td className="p-3 border-r border-slate-850 text-slate-500">#{p.code}</td>
                                  <td className="p-3 border-r border-slate-850 uppercase text-slate-200">{p.name}</td>
                                  <td className="p-3 text-center border-r border-slate-850 text-white font-bold">{p.qty}</td>
                                  <td className="p-3 text-right font-bold text-orange-400">{fmt(p.total)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </>
                        )}

                        {/* VIEW 3: EMPLOYEE REPORT LIST */}
                        {reportType === 'employee' && (
                          <>
                            <thead>
                              <tr className="bg-slate-950 text-slate-400 uppercase">
                                <th className="p-3 border-r border-slate-850">Cédula</th>
                                <th className="p-3 border-r border-slate-850">Nombre Empleado</th>
                                <th className="p-3 text-center border-r border-slate-850">N° Pedidos</th>
                                <th className="p-3 text-center border-r border-slate-850">Items Mandados</th>
                                <th className="p-3 text-right border-r border-slate-850">Total con IVA</th>
                                <th className="p-3 text-center print:table-cell">Firma Comprobación Recibido</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-850/50">
                              {Object.keys(reportsAggregateByEmployee).map(key => {
                                const emp = reportsAggregateByEmployee[key];
                                return (
                                  <tr key={key} className="hover:bg-slate-850/20">
                                    <td className="p-3 border-r border-slate-850 text-slate-400">{emp.cedula}</td>
                                    <td className="p-3 border-r border-slate-850 uppercase text-slate-200 font-bold">{key}</td>
                                    <td className="p-3 text-center border-r border-slate-850">{emp.count}</td>
                                    <td className="p-3 text-center border-r border-slate-850">{emp.items} items</td>
                                    <td className="p-3 text-right border-r border-slate-850 font-bold text-orange-400">{fmt(emp.total)}</td>
                                    <td className="p-3 text-center print:table-cell text-slate-600 italic">___________________</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </>
                        )}

                        {/* VIEW 4: DETAILED LOG */}
                        {reportType === 'detailed' && (
                          <>
                            <thead>
                              <tr className="bg-slate-950 text-slate-400 uppercase">
                                <th className="p-3 border-r border-slate-850">Fecha</th>
                                <th className="p-3 border-r border-slate-850">Cédula</th>
                                <th className="p-3 border-r border-slate-850">Empleado</th>
                                <th className="p-3 border-r border-slate-850">Cod</th>
                                <th className="p-3 border-r border-slate-850">Producto</th>
                                <th className="p-3 text-center border-r border-slate-850">Cant</th>
                                <th className="p-3 text-right border-r border-slate-850">Precio Unit. c/IVA</th>
                                <th className="p-3 text-right">Total Neto</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-850/50">
                              {processedReportRecords.map((r, index) => {
                                const costWithIva = r.price * (1 + IVA_RATE);
                                return (
                                  <tr key={index} className="hover:bg-slate-850/20">
                                    <td className="p-3 border-r border-slate-850 text-slate-500">{r.date}</td>
                                    <td className="p-3 border-r border-slate-850 text-slate-450">{r.cedula}</td>
                                    <td className="p-3 border-r border-slate-850 uppercase text-slate-200 truncate max-w-[120px]">{r.employee}</td>
                                    <td className="p-3 border-r border-slate-850 text-slate-500">#{r.code}</td>
                                    <td className="p-3 border-r border-slate-850 uppercase truncate max-w-[150px]">{r.name}</td>
                                    <td className="p-3 text-center border-r border-slate-850 text-white font-bold">{r.qty}</td>
                                    <td className="p-3 text-right border-r border-slate-850">{fmt(costWithIva)}</td>
                                    <td className="p-3 text-right font-extrabold text-orange-400">{fmt(costWithIva * r.qty)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </>
                        )}

                        {/* DEFAULT MONTH DETAILED MATRIX VIEW */}
                        {reportType === 'month' && repViewMode === 'detailed' && (
                          <>
                            <thead>
                              <tr className="bg-slate-950 text-slate-400 uppercase">
                                <th className="p-3 border-r border-slate-850">Fecha</th>
                                <th className="p-3 border-r border-slate-850">Cédula</th>
                                <th className="p-3 border-r border-slate-850">Empleado</th>
                                <th className="p-3 border-r border-slate-850">Cod</th>
                                <th className="p-3 border-r border-slate-850">Producto</th>
                                <th className="p-3 text-center border-r border-slate-850">Cant</th>
                                <th className="p-3 text-right border-r border-slate-850">Base S/IVA</th>
                                <th className="p-3 text-right">Total c/IVA</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-850/50">
                              {processedReportRecords.map((r, idx) => (
                                <tr key={idx} className="hover:bg-slate-850/20">
                                  <td className="p-3 border-r border-slate-850 text-slate-500">{r.date}</td>
                                  <td className="p-3 border-r border-slate-850 text-slate-400">{r.cedula}</td>
                                  <td className="p-3 border-r border-slate-850 uppercase text-slate-200">{r.employee}</td>
                                  <td className="p-3 border-r border-slate-850 text-slate-500">#{r.code}</td>
                                  <td className="p-3 border-r border-slate-850 uppercase truncate max-w-[160px] text-slate-300">{r.name}</td>
                                  <td className="p-3 text-center border-r border-slate-850 text-white font-extrabold">{r.qty}</td>
                                  <td className="p-3 text-right border-r border-slate-850 text-slate-500">{fmt(r.price * r.qty)}</td>
                                  <td className="p-3 text-right font-bold text-orange-400">{fmt(r.price * (1 + IVA_RATE) * r.qty)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </>
                        )}

                      </table>
                    </div>
                  </div>
                )}

              </div>
            )}

          </div>
        )}

      </div>

      {/* Print only receipt markup block - Rendered via React Portal directly inside body for absolute visibility during window.print */}
      {activePrintOrder && createPortal(
        <div id="printReceipt" className="bg-white text-black p-6 font-sans text-xs" style={{ width: '100%', maxWidth: '800px', margin: '0 auto', color: '#000000', backgroundColor: '#ffffff' }}>
          {/* 1. Header Grid with Logo and QR code */}
          <div className="grid grid-cols-12 gap-4 items-center pb-4 border-b border-gray-300">
            {/* Left: Logo and company details */}
            <div className="col-span-8 flex items-start gap-4">
              {/* Styled Logo Box like screenshot 3 */}
              <div className="border-4 border-[#0c2340] p-2 flex flex-col items-center justify-center text-center" style={{ minWidth: '160px', minHeight: '80px', borderColor: '#0c2340' }}>
                <span className="text-[#0c2340] font-black text-xl tracking-tight leading-none" style={{ fontFamily: '"Inter", sans-serif' }}>LATIN</span>
                <span className="text-[#0c2340] font-bold text-lg tracking-widest leading-none mt-1" style={{ fontFamily: '"Inter", sans-serif' }}>PRODUCTS</span>
                <span className="text-[7.5px] text-[#00b4d8] font-bold tracking-wider mt-1 whitespace-nowrap">S.A.S. • CONTROL LOGÍSTICO</span>
              </div>
              <div className="space-y-0.5" style={{ fontSize: '9px', lineHeight: '1.2' }}>
                <strong className="text-gray-900 text-[10px] block font-bold">LATIN PRODUCTS S.A.S.</strong>
                <div>NIT: 800.225.074-3</div>
                <div>RESPONSABLE DE IVA</div>
                <div>TELÉFONO: 3844090</div>
                <div>DIRECCIÓN: CARRERA 39 14-62 ACOPI - YUMBO</div>
                <div>ACTIVIDAD ECONÓMICA CIIU: 2023</div>
              </div>
            </div>

            {/* Right: QR Code and Invoice Date block */}
            <div className="col-span-4 flex flex-col items-end justify-between h-full">
              <div className="flex gap-2 items-center">
                {/* Live real-time QR code using stable QR Server API */}
                <div className="border border-gray-300 p-1 bg-white">
                  <img 
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=72x72&data=LP-${activePrintOrder.id}`} 
                    alt="QR Code" 
                    className="w-16 h-16" 
                    referrerPolicy="no-referrer"
                  />
                </div>
                
                {/* Date info nested grid */}
                <div className="text-[9px]">
                  <table className="border-collapse border border-gray-400 text-center w-full" style={{ minWidth: '150px' }}>
                    <thead>
                      <tr className="bg-gray-100 text-[8px] font-bold">
                        <th colSpan={3} className="border border-gray-400 py-0.5">FECHA EMISIÓN</th>
                      </tr>
                      <tr className="bg-gray-50 text-[7px] font-bold">
                        <th className="border border-gray-400 w-1/3 py-0.2">DÍA</th>
                        <th className="border border-gray-400 w-1/3 py-0.2">MES</th>
                        <th className="border border-gray-400 w-1/3 py-0.2">AÑO</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="font-mono font-bold text-[9px]">
                        {(() => {
                          const parsedDate = parseOrderDateDayMonthYear(activePrintOrder.date);
                          return (
                            <>
                              <td className="border border-gray-400 py-1">{parsedDate.day}</td>
                              <td className="border border-gray-400 py-1">{parsedDate.month}</td>
                              <td className="border border-gray-400 py-1">{parsedDate.year}</td>
                            </>
                          );
                        })()}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Invoice Code Banner */}
              <div className="text-right mt-2">
                <span className="text-[8px] font-mono text-gray-500 uppercase tracking-widest block font-bold">COMPROBANTE DE PEDIDO ELECTRÓNICO</span>
                <span className="text-sm font-black text-[#0c2340] tracking-wider uppercase">
                  REF: {activePrintOrder.id}
                </span>
              </div>
            </div>
          </div>

          {/* 2. Customer / Employee Info Block */}
          <div className="border border-gray-400 rounded-lg p-3 my-4 grid grid-cols-12 gap-3" style={{ fontSize: '9.5px', lineHeight: '1.3' }}>
            <div className="col-span-7 space-y-1">
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Empleado / Beneficiario:</strong> <span className="uppercase text-gray-950 font-black">{activePrintOrder.employee}</span></div>
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Cédula de Ciudadanía:</strong> <span className="font-mono text-gray-950 font-bold">{activePrintOrder.cedula}</span></div>
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Dirección:</strong> INSTALACIONES PRINCIPALES - YUMBO</div>
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Ciudad:</strong> YUMBO, VALLE DEL CAUCA</div>
            </div>
            <div className="col-span-5 space-y-1 border-l border-gray-300 pl-3">
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Vendedor Autorizado:</strong> LATIN PRODUCTS S.A.S.</div>
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Método de Pago:</strong> COMPRA DE EMPLEADO (CRÉDITO)</div>
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Medio de Pago:</strong> DESCUENTO DIRECTO DE NÓMINA</div>
              <div><strong className="text-gray-550 uppercase font-bold text-gray-600">Estado Pedido:</strong> APROBADO / REGISTRADO</div>
            </div>
          </div>

          {/* 3. Products Table */}
          <table className="w-full text-left border-collapse border border-gray-400 text-[9.5px]" style={{ color: '#000000', backgroundColor: '#ffffff' }}>
            <thead>
              <tr className="bg-gray-100 uppercase text-[8px] tracking-wider font-bold">
                <th className="border border-gray-400 p-2 text-center w-[4%]">#</th>
                <th className="border border-gray-400 p-2 w-[12%]">CÓDIGO</th>
                <th className="border border-gray-400 p-2 w-[16%]">EAN</th>
                <th className="border border-gray-400 p-2 text-center w-[8%]">CANT</th>
                <th className="border border-gray-400 p-2 w-[34%]">DESCRIPCIÓN</th>
                <th className="border border-gray-400 p-2 text-center w-[6%]">%IMP</th>
                <th className="border border-gray-400 p-2 text-right w-[10%]">VALOR UNIT.</th>
                <th className="border border-gray-400 p-2 text-center w-[6%]">%DTO</th>
                <th className="border border-gray-400 p-2 text-right w-[14%] font-bold">VALOR TOTAL</th>
              </tr>
            </thead>
            <tbody>
              {activePrintOrder.items.map((it, idx) => {
                const calculatedEan = resolveDisplayEan(it, products);
                return (
                  <tr key={it.id || idx} className="hover:bg-gray-50 uppercase">
                    <td className="border border-gray-400 p-2 text-center font-mono">{idx + 1}</td>
                    <td className="border border-gray-400 p-2 font-mono">{it.code || 'ASE-000'}</td>
                    <td className="border border-gray-400 p-2 font-mono text-gray-600">{calculatedEan}</td>
                    <td className="border border-gray-400 p-2 text-center font-bold font-mono">{Number(it.qty).toFixed(2)}</td>
                    <td className="border border-gray-400 p-2 font-bold">{it.name}</td>
                    <td className="border border-gray-400 p-2 text-center">19%</td>
                    <td className="border border-gray-400 p-2 text-right font-mono">{fmt(it.price)}</td>
                    <td className="border border-gray-400 p-2 text-center">0.0%</td>
                    <td className="border border-gray-400 p-2 text-right font-mono font-bold">{fmt(it.price * it.qty)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* 4. Totals block and Verbal amount */}
          <div className="grid grid-cols-12 gap-4 mt-3" style={{ fontSize: '9px' }}>
            {/* Left: Verbal translation & notes */}
            <div className="col-span-7 flex flex-col justify-between">
              <div className="border border-gray-400 rounded-lg p-2 bg-gray-50/50">
                <strong className="text-[7.5px] text-gray-500 uppercase block font-bold tracking-wider">VALOR EN LETRAS:</strong>
                <span className="font-bold text-gray-900 block text-[9.5px] uppercase mt-0.5">
                  {numeroALetras(activePrintOrder.total).toUpperCase()}
                </span>
              </div>
              <div className="border border-gray-400 rounded-lg p-2 mt-2" style={{ fontSize: '8px', lineHeight: '1.3' }}>
                <strong className="font-bold block text-gray-800 uppercase mb-0.5">OBSERVACIONES Y COMPROMISO:</strong>
                <div>Este es un comprobante de pedido oficial e interno autorizado por el empleado. Por medio de la firma de este documento, el empleado acepta de forma voluntaria, incondicional y expresa el descuento por nómina del valor total neto arriba detallado, de conformidad con el estatuto interno de bienestar de LATIN PRODUCTS S.A.S.</div>
              </div>
            </div>

            {/* Right: Invoice totals structure exactly like Screenshot 3 */}
            <div className="col-span-5">
              <table className="w-full text-[9px] border border-gray-400 border-collapse">
                <tbody>
                  <tr>
                    <td className="border border-gray-400 p-1.5 font-bold uppercase w-1/2">VR BRUTO:</td>
                    <td className="border border-gray-400 p-1.5 text-right font-mono w-1/2">{fmt(activePrintOrder.subtotal)}</td>
                  </tr>
                  <tr>
                    <td className="border border-gray-400 p-1.5 font-bold uppercase">DESCUENTO:</td>
                    <td className="border border-gray-400 p-1.5 text-right font-mono">$ 0</td>
                  </tr>
                  <tr>
                    <td className="border border-gray-400 p-1.5 font-bold uppercase">SUBTOTAL:</td>
                    <td className="border border-gray-400 p-1.5 text-right font-mono">{fmt(activePrintOrder.subtotal)}</td>
                  </tr>
                  <tr>
                    <td className="border border-gray-400 p-1.5 font-bold uppercase">IMPUESTO (IVA 19%):</td>
                    <td className="border border-gray-400 p-1.5 text-right font-mono">{fmt(activePrintOrder.iva)}</td>
                  </tr>
                  <tr className="receipt-total-row bg-[#0c2340] text-white">
                    <td className="border border-gray-400 p-2 font-black uppercase text-[10px]" style={{ backgroundColor: '#0c2340', color: '#ffffff' }}>VALOR A PAGAR:</td>
                    <td className="border border-gray-400 p-2 text-right font-mono font-black text-xs" style={{ backgroundColor: '#0c2340', color: '#ffffff' }}>{fmt(activePrintOrder.total)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* 5. Signatures layout */}
          <div className="grid grid-cols-2 gap-8 mt-12 mb-8">
            <div className="text-center">
              <div className="border-b border-gray-400 mx-auto w-[80%] h-12"></div>
              <span className="text-[8.5px] font-bold uppercase text-gray-700 block mt-1">FIRMA DE EMPLEADO (BENEFICIARIO)</span>
              <span className="text-[7.5px] text-gray-500 font-mono">C.C. {activePrintOrder.cedula}</span>
            </div>
            <div className="text-center">
              <div className="border-b border-gray-400 mx-auto w-[80%] h-12"></div>
              <span className="text-[8.5px] font-bold uppercase text-gray-700 block mt-1">AUTORIZADO Y AUDITADO POR</span>
              <span className="text-[7.5px] text-gray-500 font-mono">LATIN PRODUCTS S.A.S. - TALENTO HUMANO / LOGÍSTICA</span>
            </div>
          </div>

          {/* 6. Legal footnote */}
          <div className="text-center text-[7.5px] text-gray-500 uppercase tracking-wide border-t border-gray-200 pt-3 mt-4" style={{ lineHeight: '1.4' }}>
            ACTIVIDAD ECONÓMICA CIIU 2023. TRIBUTAMOS EN YUMBO ACTIVIDAD INDUSTRIAL ICA 102-97 A LA TARIFA 7 X 1000. 
            <br />
            ESTE COMPROBANTE DE VENTA DE CONTROL INTERNO GOZA DE PLENA VALIDEZ · GENERADO POR SISTEMALOG PARA LATIN PRODUCTS S.A.S.
          </div>
        </div>,
        document.body
      )}

      {/* Print only advanced report markup block - Rendered via React Portal directly inside body */}
      {isPrintingReport && createPortal(
        <div id="printReport" className="bg-white text-black p-6 font-sans text-xs" style={{ width: '100%', maxWidth: '1000px', margin: '0 auto', color: '#000000', backgroundColor: '#ffffff' }}>
          {/* Header Grid - Company logo and details omitted for Resumen Mensual, Por Productos, Por Empleados, Todo Detallado as requested */}
          <div className="border-b border-gray-400 pb-2 mb-4">
            <div className="flex justify-between items-center">
              <h2 className="text-sm font-black text-[#0c2340] tracking-wider uppercase">
                {reportType === 'month' ? `REPORTE MENSUAL: ${repMonthFilter.toUpperCase()}` : reportType === 'product' ? 'REPORTE DE INVENTARIO POR PRODUCTOS' : reportType === 'employee' ? 'REPORTE CONSOLIDADO POR PERSONA' : 'REPORTE DETALLADO DE TRANSACCIONES'}
              </h2>
              <div className="text-right" style={{ fontSize: '9px' }}>
                <div className="font-mono text-gray-500 font-bold">
                  FECHA DE IMPRESIÓN: {new Date().toLocaleDateString('es-CO')}
                </div>
                <div className="font-mono text-gray-500 uppercase mt-0.5">Filas encontradas: {processedReportRecords.length} transacciones</div>
              </div>
            </div>
          </div>

          {/* Tables Rendering */}
          <div className="w-full">
            {/* VIEW 1: MONTHLY SUMMARY */}
            {reportType === 'month' && repMonthFilter !== 'all' && repViewMode === 'summary' && (
              <table className="w-full text-left border-collapse border border-gray-400 text-xs">
                <thead>
                  <tr className="bg-gray-100 text-gray-800 uppercase font-bold text-[10px]">
                    <th className="border border-gray-400 p-2">Cód</th>
                    <th className="border border-gray-400 p-2">Producto</th>
                    <th className="border border-gray-400 p-2">Categoría</th>
                    <th className="border border-gray-400 p-2 text-center">Cant. Vendida</th>
                    <th className="border border-gray-400 p-2 text-right">Precio Base</th>
                    <th className="border border-gray-400 p-2 text-right">Total c/IVA</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const productsTallied = Object.values(reportsAggregateByProduct) as { code: string; name: string; qty: number; total: number }[];
                    const totalQty = productsTallied.reduce((acc, p) => acc + p.qty, 0);
                    const grandTotal = productsTallied.reduce((acc, p) => acc + p.total, 0);

                    return (
                      <>
                        {productsTallied.map(p => (
                          <tr key={p.name} className="uppercase">
                            <td className="border border-gray-400 p-2 text-gray-500">#{p.code || ''}</td>
                            <td className="border border-gray-400 p-2 font-bold">{p.name}</td>
                            <td className="border border-gray-400 p-2">{(p.code || '').split('-')[0] || 'Gen'}</td>
                            <td className="border border-gray-400 p-2 text-center font-bold">{p.qty}</td>
                            <td className="border border-gray-400 p-2 text-right">{fmt(p.qty > 0 ? (p.total / p.qty / (1 + IVA_RATE)) : 0)}</td>
                            <td className="border border-gray-400 p-2 text-right font-bold">{fmt(p.total)}</td>
                          </tr>
                        ))}
                        <tr className="bg-gray-100 font-bold">
                          <td colSpan={3} className="border border-gray-400 p-2 uppercase text-right">Total Consolidado Mensual</td>
                          <td className="border border-gray-400 p-2 text-center">{totalQty} u</td>
                          <td className="border border-gray-400 p-2"></td>
                          <td className="border border-gray-400 p-2 text-right">{fmt(grandTotal)}</td>
                        </tr>
                      </>
                    );
                  })()}
                </tbody>
              </table>
            )}

            {/* VIEW 2: PRODUCT AUDITING */}
            {reportType === 'product' && (
              <table className="w-full text-left border-collapse border border-gray-400 text-xs">
                <thead>
                  <tr className="bg-gray-100 text-gray-800 uppercase font-bold text-[10px]">
                    <th className="border border-gray-400 p-2">Cód</th>
                    <th className="border border-gray-400 p-2">Nombre del Producto</th>
                    <th className="border border-gray-400 p-2 text-center">Unidades Pedidas</th>
                    <th className="border border-gray-400 p-2 text-right">Venta Total c/IVA</th>
                  </tr>
                </thead>
                <tbody>
                  {(Object.values(reportsAggregateByProduct) as { code: string; name: string; qty: number; total: number }[]).sort((a, b) => b.qty - a.qty).map((p) => (
                    <tr key={p.name} className="uppercase">
                      <td className="border border-gray-400 p-2 text-gray-500">#{p.code}</td>
                      <td className="border border-gray-400 p-2 font-bold">{p.name}</td>
                      <td className="border border-gray-400 p-2 text-center font-bold">{p.qty}</td>
                      <td className="border border-gray-400 p-2 text-right font-bold">{fmt(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* VIEW 3: EMPLOYEE REPORT LIST */}
            {reportType === 'employee' && (
              <table className="w-full text-left border-collapse border border-gray-400 text-xs">
                <thead>
                  <tr className="bg-gray-100 text-gray-800 uppercase font-bold text-[10px]">
                    <th className="border border-gray-400 p-2">Cédula</th>
                    <th className="border border-gray-400 p-2">Nombre Empleado</th>
                    <th className="border border-gray-400 p-2 text-center">N° Pedidos</th>
                    <th className="border border-gray-400 p-2 text-center">Items Mandados</th>
                    <th className="border border-gray-400 p-2 text-right">Total con IVA</th>
                    <th className="border border-gray-400 p-2 text-center">Firma Comprobación Recibido</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.keys(reportsAggregateByEmployee).map(key => {
                    const emp = reportsAggregateByEmployee[key];
                    return (
                      <tr key={key} className="uppercase">
                        <td className="border border-gray-400 p-2">{emp.cedula}</td>
                        <td className="border border-gray-400 p-2 font-bold">{key}</td>
                        <td className="border border-gray-400 p-2 text-center">{emp.count}</td>
                        <td className="border border-gray-400 p-2 text-center">{emp.items} items</td>
                        <td className="border border-gray-400 p-2 text-right font-bold">{fmt(emp.total)}</td>
                        <td className="border border-gray-400 p-2 text-center text-gray-400 italic">___________________</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* VIEW 4: DETAILED LOG */}
            {reportType === 'detailed' && (
              <table className="w-full text-left border-collapse border border-gray-400 text-xs">
                <thead>
                  <tr className="bg-gray-100 text-gray-800 uppercase font-bold text-[10px]">
                    <th className="border border-gray-400 p-2">Fecha</th>
                    <th className="border border-gray-400 p-2">Cédula</th>
                    <th className="border border-gray-400 p-2">Empleado</th>
                    <th className="border border-gray-400 p-2">Cod</th>
                    <th className="border border-gray-400 p-2">Producto</th>
                    <th className="border border-gray-400 p-2 text-center">Cant</th>
                    <th className="border border-gray-400 p-2 text-right">Precio Unit. c/IVA</th>
                    <th className="border border-gray-400 p-2 text-right">Total Neto</th>
                  </tr>
                </thead>
                <tbody>
                  {processedReportRecords.map((r, index) => {
                    const costWithIva = r.price * (1 + IVA_RATE);
                    return (
                      <tr key={index} className="uppercase">
                        <td className="border border-gray-400 p-2 text-gray-500">{r.date}</td>
                        <td className="border border-gray-400 p-2">{r.cedula}</td>
                        <td className="border border-gray-400 p-2 font-bold">{r.employee}</td>
                        <td className="border border-gray-400 p-2 text-gray-500">#{r.code}</td>
                        <td className="border border-gray-400 p-2">{r.name}</td>
                        <td className="border border-gray-400 p-2 text-center font-bold">{r.qty}</td>
                        <td className="border border-gray-400 p-2 text-right">{fmt(costWithIva)}</td>
                        <td className="border border-gray-400 p-2 text-right font-bold">{fmt(costWithIva * r.qty)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* DEFAULT MONTH DETAILED MATRIX VIEW */}
            {reportType === 'month' && repViewMode === 'detailed' && (
              <table className="w-full text-left border-collapse border border-gray-400 text-xs">
                <thead>
                  <tr className="bg-gray-100 text-gray-800 uppercase font-bold text-[10px]">
                    <th className="border border-gray-400 p-2">Fecha</th>
                    <th className="border border-gray-400 p-2">Cédula</th>
                    <th className="border border-gray-400 p-2">Empleado</th>
                    <th className="border border-gray-400 p-2">Cod</th>
                    <th className="border border-gray-400 p-2">Producto</th>
                    <th className="border border-gray-400 p-2 text-center">Cant</th>
                    <th className="border border-gray-400 p-2 text-right">Base S/IVA</th>
                    <th className="border border-gray-400 p-2 text-right">Total c/IVA</th>
                  </tr>
                </thead>
                <tbody>
                  {processedReportRecords.map((r, idx) => (
                    <tr key={idx} className="uppercase">
                      <td className="border border-gray-400 p-2 text-gray-500">{r.date}</td>
                      <td className="border border-gray-400 p-2">{r.cedula}</td>
                      <td className="border border-gray-400 p-2 font-bold">{r.employee}</td>
                      <td className="border border-gray-400 p-2 text-gray-500">#{r.code}</td>
                      <td className="border border-gray-400 p-2">{r.name}</td>
                      <td className="border border-gray-400 p-2 text-center font-bold">{r.qty}</td>
                      <td className="border border-gray-400 p-2 text-right">{fmt(r.price * r.qty)}</td>
                      <td className="border border-gray-400 p-2 text-right font-bold">{fmt(r.price * (1 + IVA_RATE) * r.qty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Legal footnote */}
          <div className="text-center text-[8px] text-gray-500 uppercase tracking-wide border-t border-gray-300 pt-4 mt-8" style={{ lineHeight: '1.4' }}>
            REPORTE OFICIAL GENERADO AUTOMÁTICAMENTE PARA CONTRALORÍA DE LOGÍSTICA Y RECURSOS HUMANOS - LATIN PRODUCTS S.A.S.
            <br />
            ESTA INFORMACIÓN GOZA DE PLENA VALIDEZ Y HA SIDO GENERADA POR SISTEMALOG PARA LATIN PRODUCTS S.A.S.
          </div>
        </div>,
        document.body
      )}

      {/* Print vs PNG Choice Modal */}
      {printChoiceOrder && (
        <div className="fixed inset-0 z-[1000] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 print:hidden">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold font-mono uppercase text-white flex items-center gap-2">
                  <Printer className="w-4 h-4 text-orange-400" />
                  Imprimir o Guardar Comprobante
                </h3>
                <p className="text-[11px] font-mono text-slate-400 mt-1 uppercase truncate">
                  {printChoiceOrder.employee} · {printChoiceOrder.id}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPrintChoiceOrder(null)}
                className="p-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => triggerOrderPaperPrint(printChoiceOrder)}
                className="p-4 rounded-xl bg-slate-950 hover:bg-slate-800 border border-orange-500/40 text-left space-y-2 transition-all cursor-pointer group"
              >
                <div className="w-9 h-9 rounded-lg bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400 group-hover:scale-105 transition-transform">
                  <Printer className="w-5 h-5" />
                </div>
                <div className="text-xs font-bold font-mono uppercase text-white">Imprimir (PDF / Papel)</div>
                <p className="text-[10px] text-slate-400">Abre el diálogo de impresión o guardado en PDF.</p>
              </button>

              <button
                type="button"
                disabled={isGeneratingPng}
                onClick={() => downloadOrderReceiptPng(printChoiceOrder)}
                className="p-4 rounded-xl bg-slate-950 hover:bg-slate-800 border border-sky-500/40 text-left space-y-2 transition-all cursor-pointer group disabled:opacity-50"
              >
                <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 group-hover:scale-105 transition-transform">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div className="text-xs font-bold font-mono uppercase text-white">
                  {isGeneratingPng ? 'Generando PNG...' : 'Guardar en PNG'}
                </div>
                <p className="text-[10px] text-slate-400">Descarga el comprobante completo como imagen PNG.</p>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setPrintChoiceOrder(null)}
              className="w-full py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-400 text-[11px] font-mono uppercase cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* 3D Relief Product Preview Modal */}
      {zoomProduct && (
        <div
          className="fixed inset-0 z-[1010] bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 print:hidden animate-fade-in"
          onClick={() => setZoomProduct(null)}
        >
          <div
            className="bg-slate-900 border border-orange-500/40 rounded-2xl max-w-lg w-full overflow-hidden shadow-[0_30px_70px_-15px_rgba(0,0,0,0.95),0_0_40px_rgba(249,115,22,0.18)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative bg-gradient-to-b from-white via-slate-50 to-slate-200 p-6 flex items-center justify-center min-h-[280px] sm:min-h-[340px]">
              <img
                src={zoomProduct.image || `https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&q=80&w=600?text=${encodeURIComponent(zoomProduct.name)}`}
                alt={zoomProduct.name}
                className="max-h-[52vh] w-full object-contain drop-shadow-[0_24px_30px_rgba(15,23,42,0.45)] transition-transform duration-300 hover:scale-105"
              />
              <span className="absolute top-3 left-3 text-[10px] uppercase font-mono font-bold bg-orange-500 text-slate-950 px-2.5 py-1 rounded shadow">
                {resolveCatalogCategory(zoomProduct)}
              </span>
              <button
                type="button"
                onClick={() => setZoomProduct(null)}
                className="absolute top-3 right-3 p-1.5 rounded-lg bg-slate-950/85 hover:bg-slate-900 border border-slate-700 text-white cursor-pointer shadow"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-400 uppercase">
                  {zoomProduct.code && <span>Cod: #{zoomProduct.code}</span>}
                  <span>· EAN: {resolveDisplayEan(zoomProduct, products)}</span>
                </div>
                <h3 className="text-base font-bold text-white uppercase mt-1 leading-snug">
                  {zoomProduct.name}
                </h3>
                <div className="mt-2 flex items-baseline justify-between border-t border-slate-800 pt-2">
                  <span className="text-xs font-mono text-slate-400">Sin IVA: {fmt(zoomProduct.price)}</span>
                  <span className="text-lg font-extrabold font-mono text-orange-400">
                    {fmt(zoomProduct.price * (1 + IVA_RATE))} <span className="text-[10px] font-normal text-slate-400">c/IVA</span>
                  </span>
                </div>
              </div>

              {(() => {
                const inCart = cart.find(ci => ci.id === zoomProduct.id);
                if (inCart) {
                  return (
                    <div className="flex items-center justify-between bg-slate-950 rounded-xl p-2 border border-slate-800">
                      <button
                        type="button"
                        onClick={() => handleUpdateQty(zoomProduct.id, inCart.qty - 1)}
                        className="w-10 h-10 rounded-lg bg-rose-950/40 hover:bg-rose-900 border border-rose-900/40 text-rose-300 font-bold text-base cursor-pointer"
                      >
                        -
                      </button>
                      <span className="font-mono font-bold text-sm text-white">
                        {inCart.qty} en el carrito
                      </span>
                      <button
                        type="button"
                        onClick={() => handleUpdateQty(zoomProduct.id, inCart.qty + 1)}
                        className="w-10 h-10 rounded-lg bg-emerald-950/40 hover:bg-emerald-900 border border-emerald-900/40 text-emerald-300 font-bold text-base cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  );
                }
                return (
                  <button
                    type="button"
                    onClick={() => {
                      handleAddToCart(zoomProduct);
                      setZoomProduct(null);
                    }}
                    className="w-full py-3 bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold font-mono text-xs uppercase rounded-xl shadow transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    Agregar Pedido al Carrito
                  </button>
                );
              })()}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
