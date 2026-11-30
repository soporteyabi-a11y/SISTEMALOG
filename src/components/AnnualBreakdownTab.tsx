/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  Printer,
  TrendingUp,
  Truck,
  Ban,
  Users,
  MapPin,
  Building2,
  Search,
  UserCheck,
  CheckCircle2,
  Layers
} from 'lucide-react';
import { Order } from '../types';
import { printAnnualBreakdownReport } from '../utils/printRequest';

export interface EmployeeStoreOrderRef {
  id: string;
  date: string;
  cedula: string;
  employee: string;
  items?: Array<{ name: string; price: number; qty: number }>;
  subtotal: number;
  iva: number;
  total: number;
}

interface AnnualBreakdownTabProps {
  filteredOrders: Order[];
  employeeStoreOrders: EmployeeStoreOrderRef[];
  selectedYear: string;
  monthsLabel: string;
}

type AnnualSubView = 'resumen' | 'clientes' | 'regiones' | 'transportadoras' | 'empleados' | 'anulados';

const isEmployeeLogisticsOrder = (o: Order): boolean => {
  const tr = String(o.transportadora || '').toUpperCase();
  const cl = String(o.cliente || '').toUpperCase();
  return o.tipoPedido === 'EMPLEADO' || tr.includes('EMPLEADO') || cl.includes('(EMPLEADO)');
};

const getMacroRegion = (ciudad: string): string => {
  const c = String(ciudad || '').toLowerCase();
  if (
    c.includes('cali') ||
    c.includes('yumbo') ||
    c.includes('buenaventura') ||
    c.includes('pasto') ||
    c.includes('popayan') ||
    c.includes('popayán') ||
    c.includes('palmira') ||
    c.includes('jamundi') ||
    c.includes('jamundí') ||
    c.includes('tulua') ||
    c.includes('tuluá') ||
    c.includes('buga')
  ) {
    return 'Pacífica / Occidente';
  }
  if (
    c.includes('bogot') ||
    c.includes('medell') ||
    c.includes('antioq') ||
    c.includes('envigado') ||
    c.includes('bello') ||
    c.includes('itag') ||
    c.includes('sabaneta') ||
    c.includes('bucaramanga') ||
    c.includes('floridablanca') ||
    c.includes('giron') ||
    c.includes('girón') ||
    c.includes('pereira') ||
    c.includes('manizales') ||
    c.includes('ibagu') ||
    c.includes('armenia') ||
    c.includes('neiva') ||
    c.includes('tunja') ||
    c.includes('cucuta') ||
    c.includes('cúcuta') ||
    c.includes('villavicencio')
  ) {
    return 'Andina / Centro-Norte';
  }
  if (
    c.includes('barranquilla') ||
    c.includes('soledad') ||
    c.includes('cartagena') ||
    c.includes('santa marta') ||
    c.includes('valledupar') ||
    c.includes('sincelejo') ||
    c.includes('monter') ||
    c.includes('riohacha')
  ) {
    return 'Caribe Logístico';
  }
  return 'Ejes de Distribución Nacional';
};

const normalizeCityName = (city: string): string =>
  (city || 'SIN CIUDAD')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim() || 'SIN CIUDAD';

const normalizePersonKey = (name: string): string =>
  String(name || '')
    .replace(/\(EMPLEADO\)/gi, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

export default function AnnualBreakdownTab({
  filteredOrders,
  employeeStoreOrders,
  selectedYear,
  monthsLabel
}: AnnualBreakdownTabProps) {
  const [subView, setSubView] = useState<AnnualSubView>('resumen');
  const [searchText, setSearchText] = useState('');
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const yearLabel = selectedYear ? `Año ${selectedYear}` : 'Histórico Completo';

  const fmtCOP = (v: number) => '$' + Math.round(v || 0).toLocaleString('es-CO');
  const fmtPct = (v: number) => `${(v || 0).toFixed(2)}%`;

  const annual = useMemo(() => {
    let totalVentaFacturada = 0;
    let totalFlete = 0;
    let totalBoxes = 0;
    let totalPesoKg = 0;
    let ordersBilledCount = 0;

    let pendingVentaRef = 0;
    let pendingCount = 0;

    let totalAnuladoValor = 0;
    let totalAnuladoCount = 0;
    let totalAnuladoCajas = 0;
    let totalAnuladoPesoKg = 0;

    let empLogVenta = 0;
    let empLogCount = 0;
    let empLogAnuladoCount = 0;
    let empLogAnuladoValor = 0;

    const clientMap = new Map<
      string,
      {
        name: string;
        ordersCount: number;
        ventaFacturada: number;
        flete: number;
        cajas: number;
        pesoKg: number;
        anuladosCount: number;
        anuladosValor: number;
      }
    >();

    const macroRegionMap = new Map<
      string,
      {
        name: string;
        ordersCount: number;
        ventaFacturada: number;
        flete: number;
        pesoKg: number;
        anuladosCount: number;
        anuladosValor: number;
      }
    >();

    const cityMap = new Map<
      string,
      {
        name: string;
        macroRegion: string;
        ordersCount: number;
        ventaFacturada: number;
        flete: number;
        pesoKg: number;
        anuladosCount: number;
        anuladosValor: number;
      }
    >();

    const carrierMap = new Map<
      string,
      {
        name: string;
        ordersCount: number;
        ventaTransportada: number;
        fletePagado: number;
        cajas: number;
        pesoKg: number;
        anuladosCount: number;
        anuladosValor: number;
      }
    >();

    const cancelledList: Array<{
      id: string;
      pv: string;
      oc: string;
      fecha: string;
      cliente: string;
      ciudad: string;
      transportadora: string;
      cajas: number;
      peso: number;
      venta: number;
      motivo: string;
    }> = [];

    const employeeCombinedMap = new Map<
      string,
      {
        name: string;
        cedula: string;
        pedidosLogistica: number;
        ventaLogistica: number;
        comprasTienda: number;
        totalTienda: number;
        anuladosLogistica: number;
      }
    >();

    const ensureClient = (name: string) => {
      const key = name || 'SIN CLIENTE';
      if (!clientMap.has(key)) {
        clientMap.set(key, {
          name: key,
          ordersCount: 0,
          ventaFacturada: 0,
          flete: 0,
          cajas: 0,
          pesoKg: 0,
          anuladosCount: 0,
          anuladosValor: 0
        });
      }
      return clientMap.get(key)!;
    };

    const ensureMacroRegion = (name: string) => {
      if (!macroRegionMap.has(name)) {
        macroRegionMap.set(name, {
          name,
          ordersCount: 0,
          ventaFacturada: 0,
          flete: 0,
          pesoKg: 0,
          anuladosCount: 0,
          anuladosValor: 0
        });
      }
      return macroRegionMap.get(name)!;
    };

    const ensureCity = (city: string, macro: string) => {
      if (!cityMap.has(city)) {
        cityMap.set(city, {
          name: city,
          macroRegion: macro,
          ordersCount: 0,
          ventaFacturada: 0,
          flete: 0,
          pesoKg: 0,
          anuladosCount: 0,
          anuladosValor: 0
        });
      }
      return cityMap.get(city)!;
    };

    const ensureCarrier = (name: string) => {
      const key = name || 'SIN TRANSPORTADORA';
      if (!carrierMap.has(key)) {
        carrierMap.set(key, {
          name: key,
          ordersCount: 0,
          ventaTransportada: 0,
          fletePagado: 0,
          cajas: 0,
          pesoKg: 0,
          anuladosCount: 0,
          anuladosValor: 0
        });
      }
      return carrierMap.get(key)!;
    };

    const ensureEmployee = (rawName: string, cedula = '') => {
      const norm = normalizePersonKey(rawName) || 'COLABORADOR SIN NOMBRE';
      if (!employeeCombinedMap.has(norm)) {
        employeeCombinedMap.set(norm, {
          name: rawName.replace(/\(EMPLEADO\)/gi, '').trim() || norm,
          cedula,
          pedidosLogistica: 0,
          ventaLogistica: 0,
          comprasTienda: 0,
          totalTienda: 0,
          anuladosLogistica: 0
        });
      } else if (cedula && !employeeCombinedMap.get(norm)!.cedula) {
        employeeCombinedMap.get(norm)!.cedula = cedula;
      }
      return employeeCombinedMap.get(norm)!;
    };

    filteredOrders.forEach(o => {
      const clientName = String(o.cliente || 'SIN CLIENTE').trim() || 'SIN CLIENTE';
      const cityName = normalizeCityName(o.ciudad);
      const macroName = getMacroRegion(o.ciudad);
      const isEmp = isEmployeeLogisticsOrder(o);
      const carrierName = isEmp
        ? String(o.transportadora || 'ENTREGA DIRECTA (EMPLEADO)').trim()
        : String(o.transportadora || 'SIN ASIGNAR').trim() || 'SIN ASIGNAR';

      const cEntry = ensureClient(clientName);
      const mrEntry = ensureMacroRegion(macroName);
      const cityEntry = ensureCity(cityName, macroName);
      const trEntry = ensureCarrier(carrierName);

      if (o.estado === 'Anulado') {
        const valAnulado = Number(o.venta) || Number(o.facturado) || 0;
        const cajasAnu = Number(o.cajas) || 0;
        const pesoAnu = Number(o.peso) || 0;

        totalAnuladoCount += 1;
        totalAnuladoValor += valAnulado;
        totalAnuladoCajas += cajasAnu;
        totalAnuladoPesoKg += pesoAnu;

        cEntry.anuladosCount += 1;
        cEntry.anuladosValor += valAnulado;
        mrEntry.anuladosCount += 1;
        mrEntry.anuladosValor += valAnulado;
        cityEntry.anuladosCount += 1;
        cityEntry.anuladosValor += valAnulado;
        trEntry.anuladosCount += 1;
        trEntry.anuladosValor += valAnulado;

        if (isEmp) {
          empLogAnuladoCount += 1;
          empLogAnuladoValor += valAnulado;
          const empEntry = ensureEmployee(clientName);
          empEntry.anuladosLogistica += 1;
        }

        cancelledList.push({
          id: o.id,
          pv: o.pv || o.id,
          oc: o.oc || '',
          fecha: o.fechaFactura || o.fechaSalida || o.fechaIngreso || '',
          cliente: clientName,
          ciudad: cityName,
          transportadora: carrierName,
          cajas: cajasAnu,
          peso: pesoAnu,
          venta: valAnulado,
          motivo: o.anuladoMotivo || o.obs || 'Sin motivo registrado'
        });
        return;
      }

      if (o.estado === 'Entregado' || o.estado === 'Despachado' || o.estado === 'En Sitio / Bodega') {
        const sale = Number(o.facturado) > 0 ? Number(o.facturado) : Number(o.venta) || 0;
        const flete = Number(o.flete) || 0;
        const boxes = Number(o.cajasFact) > 0 ? Number(o.cajasFact) : Number(o.cajas) || 0;
        const weight = Number(o.pesoFact) > 0 ? Number(o.pesoFact) : Number(o.peso) || 0;

        ordersBilledCount += 1;
        totalVentaFacturada += sale;
        totalFlete += flete;
        totalBoxes += boxes;
        totalPesoKg += weight;

        cEntry.ordersCount += 1;
        cEntry.ventaFacturada += sale;
        cEntry.flete += flete;
        cEntry.cajas += boxes;
        cEntry.pesoKg += weight;

        mrEntry.ordersCount += 1;
        mrEntry.ventaFacturada += sale;
        mrEntry.flete += flete;
        mrEntry.pesoKg += weight;

        cityEntry.ordersCount += 1;
        cityEntry.ventaFacturada += sale;
        cityEntry.flete += flete;
        cityEntry.pesoKg += weight;

        trEntry.ordersCount += 1;
        trEntry.ventaTransportada += sale;
        trEntry.fletePagado += flete;
        trEntry.cajas += boxes;
        trEntry.pesoKg += weight;

        if (isEmp) {
          empLogCount += 1;
          empLogVenta += sale;
          const empEntry = ensureEmployee(clientName);
          empEntry.pedidosLogistica += 1;
          empEntry.ventaLogistica += sale;
        }
      } else if (o.estado === 'Pendiente' || o.estado === 'En Cargue') {
        pendingCount += 1;
        pendingVentaRef += Number(o.venta) || 0;
      }
    });

    // Tienda Interna Empleados aggregations
    let empStoreSubtotal = 0;
    let empStoreIva = 0;
    let empStoreTotal = 0;
    const storeEmpSet = new Set<string>();

    employeeStoreOrders.forEach(eo => {
      const total = Number(eo.total) || 0;
      const sub = Number(eo.subtotal) || 0;
      const iva = Number(eo.iva) || 0;
      empStoreSubtotal += sub;
      empStoreIva += iva;
      empStoreTotal += total;
      const normKey = normalizePersonKey(eo.employee || eo.cedula || 'EMPLEADO');
      storeEmpSet.add(normKey);

      const empEntry = ensureEmployee(eo.employee || 'Colaborador', eo.cedula || '');
      empEntry.comprasTienda += 1;
      empEntry.totalTienda += total;
    });

    const empStoreCount = employeeStoreOrders.length;
    const totalVentaConsolidada = totalVentaFacturada + empStoreTotal;
    const empConsolidadoTotal = empLogVenta + empStoreTotal;

    const impactoFletePct = totalVentaFacturada > 0 ? (totalFlete / totalVentaFacturada) * 100 : 0;
    const ventaBrutaConAnulado = totalVentaFacturada + totalAnuladoValor;
    const anuladoPctSobreBruto = ventaBrutaConAnulado > 0 ? (totalAnuladoValor / ventaBrutaConAnulado) * 100 : 0;
    const anuladoPctSobreConsolidado =
      totalVentaConsolidada + totalAnuladoValor > 0
        ? (totalAnuladoValor / (totalVentaConsolidada + totalAnuladoValor)) * 100
        : 0;

    const empLogPctSobreLogistica = totalVentaFacturada > 0 ? (empLogVenta / totalVentaFacturada) * 100 : 0;
    const empStorePctSobreConsolidado = totalVentaConsolidada > 0 ? (empStoreTotal / totalVentaConsolidada) * 100 : 0;
    const empPctSobreConsolidado = totalVentaConsolidada > 0 ? (empConsolidadoTotal / totalVentaConsolidada) * 100 : 0;

    const commercialVentaFacturada = Math.max(0, totalVentaFacturada - empLogVenta);
    const commercialPctSobreConsolidado =
      totalVentaConsolidada > 0 ? (commercialVentaFacturada / totalVentaConsolidada) * 100 : 0;

    const clients = Array.from(clientMap.values())
      .filter(c => c.ordersCount > 0 || c.anuladosCount > 0)
      .map(c => ({
        ...c,
        pctPartVenta: totalVentaFacturada > 0 ? (c.ventaFacturada / totalVentaFacturada) * 100 : 0,
        pctPartFlete: totalFlete > 0 ? (c.flete / totalFlete) * 100 : 0,
        pctImpactoFlete: c.ventaFacturada > 0 ? (c.flete / c.ventaFacturada) * 100 : 0,
        pctAnuladoCliente:
          c.ventaFacturada + c.anuladosValor > 0
            ? (c.anuladosValor / (c.ventaFacturada + c.anuladosValor)) * 100
            : 0
      }))
      .sort((a, b) => b.ventaFacturada - a.ventaFacturada || b.anuladosValor - a.anuladosValor);

    const macroRegions = Array.from(macroRegionMap.values())
      .filter(r => r.ordersCount > 0 || r.anuladosCount > 0)
      .map(r => ({
        ...r,
        toneladas: r.pesoKg / 1000,
        pctPartVenta: totalVentaFacturada > 0 ? (r.ventaFacturada / totalVentaFacturada) * 100 : 0,
        pctPartFlete: totalFlete > 0 ? (r.flete / totalFlete) * 100 : 0,
        pctImpactoFlete: r.ventaFacturada > 0 ? (r.flete / r.ventaFacturada) * 100 : 0
      }))
      .sort((a, b) => b.ventaFacturada - a.ventaFacturada);

    const cities = Array.from(cityMap.values())
      .filter(c => c.ordersCount > 0 || c.anuladosCount > 0)
      .map(c => ({
        ...c,
        toneladas: c.pesoKg / 1000,
        pctPartVenta: totalVentaFacturada > 0 ? (c.ventaFacturada / totalVentaFacturada) * 100 : 0,
        pctPartFlete: totalFlete > 0 ? (c.flete / totalFlete) * 100 : 0,
        pctImpactoFlete: c.ventaFacturada > 0 ? (c.flete / c.ventaFacturada) * 100 : 0
      }))
      .sort((a, b) => b.ventaFacturada - a.ventaFacturada);

    const carriers = Array.from(carrierMap.values())
      .filter(t => t.ordersCount > 0 || t.anuladosCount > 0)
      .map(t => ({
        ...t,
        pctPartVenta: totalVentaFacturada > 0 ? (t.ventaTransportada / totalVentaFacturada) * 100 : 0,
        pctPartFlete: totalFlete > 0 ? (t.fletePagado / totalFlete) * 100 : 0,
        pctImpactoFlete: t.ventaTransportada > 0 ? (t.fletePagado / t.ventaTransportada) * 100 : 0,
        costoPorKg: t.pesoKg > 0 ? t.fletePagado / t.pesoKg : 0,
        costoPorCaja: t.cajas > 0 ? t.fletePagado / t.cajas : 0
      }))
      .sort((a, b) => b.fletePagado - a.fletePagado || b.ventaTransportada - a.ventaTransportada);

    const employees = Array.from(employeeCombinedMap.values())
      .map(e => {
        const totalVenta = e.ventaLogistica + e.totalTienda;
        const ordersCount = e.pedidosLogistica + e.comprasTienda;
        const canal =
          e.pedidosLogistica > 0 && e.comprasTienda > 0
            ? 'Logística + Tienda'
            : e.pedidosLogistica > 0
            ? 'Logística (Empleado)'
            : 'Tienda Interna';
        return {
          ...e,
          canal,
          ordersCount,
          totalVenta,
          pctSobreEmp: empConsolidadoTotal > 0 ? (totalVenta / empConsolidadoTotal) * 100 : 0,
          pctSobreConsolidado: totalVentaConsolidada > 0 ? (totalVenta / totalVentaConsolidada) * 100 : 0
        };
      })
      .sort((a, b) => b.totalVenta - a.totalVenta);

    const cancelled = [...cancelledList].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));

    return {
      totalVentaFacturada,
      totalVentaConsolidada,
      commercialVentaFacturada,
      commercialPctSobreConsolidado,
      pendingVentaRef,
      pendingCount,
      ordersBilledCount,
      totalFlete,
      impactoFletePct,
      totalBoxes,
      totalPesoKg,
      totalAnuladoValor,
      totalAnuladoCount,
      totalAnuladoCajas,
      totalAnuladoPesoKg,
      anuladoPctSobreBruto,
      anuladoPctSobreConsolidado,
      empLogVenta,
      empLogCount,
      empLogAnuladoCount,
      empLogAnuladoValor,
      empLogPctSobreLogistica,
      empStoreSubtotal,
      empStoreIva,
      empStoreTotal,
      empStoreCount,
      empStoreUniqueCount: storeEmpSet.size,
      empStorePctSobreConsolidado,
      empConsolidadoTotal,
      empPctSobreConsolidado,
      clients,
      macroRegions,
      cities,
      carriers,
      employees,
      cancelled
    };
  }, [filteredOrders, employeeStoreOrders]);

  const query = searchText.trim().toLowerCase();

  const filteredClients = useMemo(
    () => (query ? annual.clients.filter(c => c.name.toLowerCase().includes(query)) : annual.clients),
    [annual.clients, query]
  );

  const filteredCities = useMemo(
    () =>
      query
        ? annual.cities.filter(c => c.name.toLowerCase().includes(query) || c.macroRegion.toLowerCase().includes(query))
        : annual.cities,
    [annual.cities, query]
  );

  const filteredCarriers = useMemo(
    () => (query ? annual.carriers.filter(c => c.name.toLowerCase().includes(query)) : annual.carriers),
    [annual.carriers, query]
  );

  const filteredEmployees = useMemo(
    () =>
      query
        ? annual.employees.filter(
            e =>
              e.name.toLowerCase().includes(query) ||
              e.cedula.toLowerCase().includes(query) ||
              e.canal.toLowerCase().includes(query)
          )
        : annual.employees,
    [annual.employees, query]
  );

  const filteredCancelled = useMemo(
    () =>
      query
        ? annual.cancelled.filter(
            c =>
              c.pv.toLowerCase().includes(query) ||
              c.cliente.toLowerCase().includes(query) ||
              c.ciudad.toLowerCase().includes(query) ||
              c.motivo.toLowerCase().includes(query)
          )
        : annual.cancelled,
    [annual.cancelled, query]
  );

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();

    const resumenRows = [
      { Concepto: 'Período Analizado', Valor: `${yearLabel} (${monthsLabel})` },
      { Concepto: 'Total Venta Facturada Logística (COP)', Valor: Math.round(annual.totalVentaFacturada) },
      { Concepto: 'Total Tienda Interna Empleados (COP)', Valor: Math.round(annual.empStoreTotal) },
      { Concepto: 'Gran Total Venta Consolidada (COP)', Valor: Math.round(annual.totalVentaConsolidada) },
      { Concepto: 'Órdenes Operativas Facturadas', Valor: annual.ordersBilledCount },
      { Concepto: 'Referencia Pendiente por Facturar (COP)', Valor: Math.round(annual.pendingVentaRef) },
      { Concepto: 'Total Flete Logístico (COP)', Valor: Math.round(annual.totalFlete) },
      { Concepto: 'Impacto Global Flete sobre Venta Logística (%)', Valor: Number(annual.impactoFletePct.toFixed(2)) },
      { Concepto: 'Peso Total Despachado (Kg)', Valor: Math.round(annual.totalPesoKg) },
      { Concepto: 'Cajas Totales Despachadas', Valor: annual.totalBoxes },
      { Concepto: 'Total Anulado (COP)', Valor: Math.round(annual.totalAnuladoValor) },
      { Concepto: 'Órdenes Anuladas (#)', Valor: annual.totalAnuladoCount },
      { Concepto: '% Anulación sobre Venta Bruta', Valor: Number(annual.anuladoPctSobreBruto.toFixed(2)) },
      { Concepto: 'Empleados - Despachos Logística (COP)', Valor: Math.round(annual.empLogVenta) },
      { Concepto: 'Empleados - Tienda Interna (COP)', Valor: Math.round(annual.empStoreTotal) },
      { Concepto: 'Empleados - Total Consolidado (COP)', Valor: Math.round(annual.empConsolidadoTotal) },
      { Concepto: 'Empleados - % Impacto sobre Venta Consolidada', Valor: Number(annual.empPctSobreConsolidado.toFixed(2)) }
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumenRows), 'Resumen_Anual');

    const clientRows = annual.clients.map(c => ({
      Cliente: c.name,
      Ordenes: c.ordersCount,
      Venta_Facturada_COP: Math.round(c.ventaFacturada),
      Participacion_Venta_Pct: Number(c.pctPartVenta.toFixed(2)),
      Flete_COP: Math.round(c.flete),
      Participacion_Flete_Pct: Number(c.pctPartFlete.toFixed(2)),
      Impacto_Flete_Venta_Pct: Number(c.pctImpactoFlete.toFixed(2)),
      Cajas: c.cajas,
      Peso_Kg: Math.round(c.pesoKg),
      Anulados_Cant: c.anuladosCount,
      Anulados_COP: Math.round(c.anuladosValor)
    }));
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(clientRows.length ? clientRows : [{ Mensaje: 'Sin registros' }]),
      'Impacto_Clientes'
    );

    const regionRows = [
      ...annual.macroRegions.map(r => ({
        Nivel: 'MACRO-REGION',
        Region_Ciudad: r.name,
        Ordenes: r.ordersCount,
        Venta_Facturada_COP: Math.round(r.ventaFacturada),
        Participacion_Venta_Pct: Number(r.pctPartVenta.toFixed(2)),
        Flete_COP: Math.round(r.flete),
        Participacion_Flete_Pct: Number(r.pctPartFlete.toFixed(2)),
        Impacto_Flete_Venta_Pct: Number(r.pctImpactoFlete.toFixed(2)),
        Toneladas: Number(r.toneladas.toFixed(2)),
        Anulados_COP: Math.round(r.anuladosValor)
      })),
      ...annual.cities.map(c => ({
        Nivel: `CIUDAD (${c.macroRegion})`,
        Region_Ciudad: c.name,
        Ordenes: c.ordersCount,
        Venta_Facturada_COP: Math.round(c.ventaFacturada),
        Participacion_Venta_Pct: Number(c.pctPartVenta.toFixed(2)),
        Flete_COP: Math.round(c.flete),
        Participacion_Flete_Pct: Number(c.pctPartFlete.toFixed(2)),
        Impacto_Flete_Venta_Pct: Number(c.pctImpactoFlete.toFixed(2)),
        Toneladas: Number(c.toneladas.toFixed(2)),
        Anulados_COP: Math.round(c.anuladosValor)
      }))
    ];
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(regionRows.length ? regionRows : [{ Mensaje: 'Sin registros' }]),
      'Impacto_Regiones'
    );

    const carrierRows = annual.carriers.map(t => ({
      Transportadora: t.name,
      Despachos: t.ordersCount,
      Venta_Transportada_COP: Math.round(t.ventaTransportada),
      Participacion_Venta_Pct: Number(t.pctPartVenta.toFixed(2)),
      Flete_Pagado_COP: Math.round(t.fletePagado),
      Participacion_Gasto_Flete_Pct: Number(t.pctPartFlete.toFixed(2)),
      Impacto_Flete_Venta_Pct: Number(t.pctImpactoFlete.toFixed(2)),
      Peso_Kg: Math.round(t.pesoKg),
      Costo_Por_Kg_COP: Math.round(t.costoPorKg),
      Anulados_Cant: t.anuladosCount
    }));
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(carrierRows.length ? carrierRows : [{ Mensaje: 'Sin registros' }]),
      'Impacto_Transportadoras'
    );

    const employeeRows = annual.employees.map(e => ({
      Colaborador: e.name,
      Cedula: e.cedula || 'N/D',
      Canal: e.canal,
      Pedidos_Logistica: e.pedidosLogistica,
      Venta_Logistica_COP: Math.round(e.ventaLogistica),
      Compras_Tienda_Interna: e.comprasTienda,
      Total_Tienda_COP: Math.round(e.totalTienda),
      Total_Consolidado_COP: Math.round(e.totalVenta),
      Pct_Sobre_Empleados: Number(e.pctSobreEmp.toFixed(2)),
      Pct_Sobre_Consolidado_Anual: Number(e.pctSobreConsolidado.toFixed(2))
    }));
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(employeeRows.length ? employeeRows : [{ Mensaje: 'Sin pedidos de empleados' }]),
      'Impacto_Empleados'
    );

    const cancelledRows = annual.cancelled.map(a => ({
      PV: a.pv,
      OC: a.oc,
      Fecha: a.fecha,
      Cliente: a.cliente,
      Ciudad: a.ciudad,
      Transportadora: a.transportadora,
      Cajas: a.cajas,
      Peso_Kg: a.peso,
      Valor_Anulado_COP: Math.round(a.venta),
      Motivo_Anulacion: a.motivo
    }));
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(cancelledRows.length ? cancelledRows : [{ Mensaje: 'Sin órdenes anuladas' }]),
      'Detalle_Anulados'
    );

    const safeYear = selectedYear || 'Historico';
    const fileName = `Resumen_Ejecutivo_Anual_${safeYear}.xlsx`;
    XLSX.writeFile(wb, fileName);
    setExportMessage(`Excel descargado: ${fileName}`);
    setTimeout(() => setExportMessage(null), 4000);
  };

  const handlePrintPdf = () => {
    printAnnualBreakdownReport({
      yearLabel,
      monthsLabel,
      totalVentaFacturada: annual.totalVentaFacturada,
      totalVentaConsolidada: annual.totalVentaConsolidada,
      pendingVentaRef: annual.pendingVentaRef,
      ordersBilledCount: annual.ordersBilledCount,
      totalFlete: annual.totalFlete,
      impactoFletePct: annual.impactoFletePct,
      totalPesoKg: annual.totalPesoKg,
      totalAnuladoValor: annual.totalAnuladoValor,
      totalAnuladoCount: annual.totalAnuladoCount,
      anuladoPctSobreBruto: annual.anuladoPctSobreBruto,
      empLogVenta: annual.empLogVenta,
      empLogCount: annual.empLogCount,
      empStoreTotal: annual.empStoreTotal,
      empStoreCount: annual.empStoreCount,
      empConsolidadoTotal: annual.empConsolidadoTotal,
      empPctSobreConsolidado: annual.empPctSobreConsolidado,
      clients: annual.clients,
      regions: annual.macroRegions,
      carriers: annual.carriers,
      employees: annual.employees,
      cancelled: annual.cancelled
    });
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header + Action Buttons */}
      <div className="border-b border-sky-950/60 pb-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-sm font-display font-black text-white uppercase tracking-wider flex items-center gap-2">
            <Layers className="w-4 h-4 text-hud-accent" />
            15. Desglose Ejecutivo Anual Consolidado ({yearLabel})
          </h3>
          <p className="text-[11px] text-slate-400">
            Venta facturada real, fletes, anulaciones e impactos porcentuales por clientes, regiones, transportadoras y empleados · Período: {monthsLabel}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[10.5px] font-mono font-bold uppercase tracking-wider flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Exportar Excel (.xlsx)
          </button>
          <button
            type="button"
            onClick={handlePrintPdf}
            className="px-3 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[10.5px] font-mono font-bold uppercase tracking-wider flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" /> Imprimir / PDF
          </button>
        </div>
      </div>

      {exportMessage && (
        <div className="bg-emerald-950/40 border border-emerald-500/40 text-emerald-300 px-3 py-2 rounded-lg text-[11px] font-mono flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{exportMessage}</span>
        </div>
      )}

      {/* 4 Core Annual Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* 1. Total Venta Facturada */}
        <div className="bg-slate-950/60 border border-emerald-500/30 rounded-lg p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
            <span>1. Total Venta Facturada</span>
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="text-lg font-mono font-extrabold text-emerald-400 tabular-nums">
            {fmtCOP(annual.totalVentaFacturada)}
          </div>
          <div className="text-[10px] font-mono text-slate-400 space-y-0.5">
            <div>
              <strong className="text-white">{annual.ordersBilledCount}</strong> órd. operativas ·{' '}
              <span className="text-slate-500">Pend. x facturar: {fmtCOP(annual.pendingVentaRef)}</span>
            </div>
            <div className="text-cyan-300">
              Consolidado c/ Tienda Emp: <strong className="tabular-nums">{fmtCOP(annual.totalVentaConsolidada)}</strong>
            </div>
          </div>
        </div>

        {/* 2. Total Flete */}
        <div className="bg-slate-950/60 border border-amber-500/30 rounded-lg p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
            <span>2. Total Flete Logístico</span>
            <Truck className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="text-lg font-mono font-extrabold text-white tabular-nums">
            {fmtCOP(annual.totalFlete)}
          </div>
          <div className="text-[10px] font-mono text-slate-400 space-y-0.5">
            <div>
              Impacto s/ Venta:{' '}
              <strong className={annual.impactoFletePct > 12 ? 'text-rose-400' : annual.impactoFletePct > 10 ? 'text-amber-400' : 'text-emerald-400'}>
                {fmtPct(annual.impactoFletePct)}
              </strong>
            </div>
            <div>
              Movilizado: <strong className="text-slate-200">{(annual.totalPesoKg / 1000).toFixed(2)} Ton</strong> ({annual.totalBoxes.toLocaleString('es-CO')} cj)
            </div>
          </div>
        </div>

        {/* 3. Lo Anulado */}
        <div className="bg-slate-950/60 border border-rose-500/30 rounded-lg p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
            <span>3. Lo Anulado</span>
            <Ban className="w-3.5 h-3.5 text-rose-400" />
          </div>
          <div className="text-lg font-mono font-extrabold text-rose-400 tabular-nums">
            {fmtCOP(annual.totalAnuladoValor)}
          </div>
          <div className="text-[10px] font-mono text-slate-400 space-y-0.5">
            <div>
              <strong className="text-white">{annual.totalAnuladoCount}</strong> órd. anuladas · Impacto s/ bruto:{' '}
              <strong className="text-rose-300">{fmtPct(annual.anuladoPctSobreBruto)}</strong>
            </div>
            <div className="text-slate-500">
              {annual.totalAnuladoCajas.toLocaleString('es-CO')} cj · {(annual.totalAnuladoPesoKg / 1000).toFixed(2)} Ton anuladas
            </div>
          </div>
        </div>

        {/* 4. Impacto Empleados Dual */}
        <div className="bg-slate-950/60 border border-cyan-500/30 rounded-lg p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
            <span>4. Empleados (Logística + Tienda)</span>
            <UserCheck className="w-3.5 h-3.5 text-cyan-400" />
          </div>
          <div className="text-lg font-mono font-extrabold text-cyan-300 tabular-nums">
            {fmtCOP(annual.empConsolidadoTotal)}
          </div>
          <div className="text-[10px] font-mono text-slate-400 space-y-0.5">
            <div>
              Logística ({annual.empLogCount}): <strong className="text-slate-200">{fmtCOP(annual.empLogVenta)}</strong> · Tienda ({annual.empStoreCount}):{' '}
              <strong className="text-slate-200">{fmtCOP(annual.empStoreTotal)}</strong>
            </div>
            <div>
              Participación s/ Consolidado: <strong className="text-cyan-300">{fmtPct(annual.empPctSobreConsolidado)}</strong>
            </div>
          </div>
        </div>
      </div>

      {/* Sub-navigation & Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-950/50 border border-slate-800/80 rounded-lg p-2">
        <div className="flex flex-wrap items-center gap-1">
          {[
            { id: 'resumen' as AnnualSubView, label: 'Resumen General' },
            { id: 'clientes' as AnnualSubView, label: `Clientes (${annual.clients.length})` },
            { id: 'regiones' as AnnualSubView, label: `Regiones (${annual.cities.length})` },
            { id: 'transportadoras' as AnnualSubView, label: `Transportadoras (${annual.carriers.length})` },
            { id: 'empleados' as AnnualSubView, label: `Empleados (${annual.employees.length})` },
            { id: 'anulados' as AnnualSubView, label: `Anulados (${annual.cancelled.length})` }
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubView(tab.id)}
              className={`px-3 py-1.5 rounded-md text-[10.5px] font-mono font-bold transition cursor-pointer ${
                subView === tab.id
                  ? 'bg-hud-accent text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-white hover:bg-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {subView !== 'resumen' && (
          <div className="relative w-full lg:w-64">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
              placeholder="Filtrar registros..."
              className="w-full bg-slate-900 border border-slate-800 rounded-md pl-8 pr-3 py-1.5 text-[11px] font-mono text-white outline-none focus:border-hud-accent"
            />
          </div>
        )}
      </div>

      {/* SUBVIEW: RESUMEN GENERAL */}
      {subView === 'resumen' && (
        <div className="space-y-5">
          {/* Macro-Distribution Bar: Comercial vs Empleados vs Anulado */}
          <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <span className="font-bold text-white uppercase tracking-wider">Composición Anual de Venta e Impactos</span>
              <span className="text-slate-400">
                Base Bruta + Tienda: <strong className="text-white tabular-nums">{fmtCOP(annual.totalVentaConsolidada + annual.totalAnuladoValor)}</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px] font-mono">
              <div className="p-3 rounded bg-slate-900/60 border border-slate-800 space-y-1.5">
                <div className="flex justify-between text-slate-300">
                  <span>Venta Comercial (Clientes)</span>
                  <strong className="text-emerald-400">{fmtPct(annual.commercialPctSobreConsolidado)}</strong>
                </div>
                <div className="text-sm font-bold text-white tabular-nums">{fmtCOP(annual.commercialVentaFacturada)}</div>
                <div className="h-1.5 bg-slate-950 rounded-full overflow-hidden">
                  <div className="h-full bg-emerald-400" style={{ width: `${Math.min(100, annual.commercialPctSobreConsolidado)}%` }} />
                </div>
              </div>

              <div className="p-3 rounded bg-slate-900/60 border border-slate-800 space-y-1.5">
                <div className="flex justify-between text-slate-300">
                  <span>Venta Empleados (Log. + Tienda)</span>
                  <strong className="text-cyan-300">{fmtPct(annual.empPctSobreConsolidado)}</strong>
                </div>
                <div className="text-sm font-bold text-white tabular-nums">{fmtCOP(annual.empConsolidadoTotal)}</div>
                <div className="h-1.5 bg-slate-950 rounded-full overflow-hidden">
                  <div className="h-full bg-cyan-400" style={{ width: `${Math.min(100, annual.empPctSobreConsolidado)}%` }} />
                </div>
              </div>

              <div className="p-3 rounded bg-slate-900/60 border border-slate-800 space-y-1.5">
                <div className="flex justify-between text-slate-300">
                  <span>Pérdida / Merma por Anulación</span>
                  <strong className="text-rose-400">{fmtPct(annual.anuladoPctSobreConsolidado)}</strong>
                </div>
                <div className="text-sm font-bold text-white tabular-nums">{fmtCOP(annual.totalAnuladoValor)}</div>
                <div className="h-1.5 bg-slate-950 rounded-full overflow-hidden">
                  <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, annual.anuladoPctSobreConsolidado)}%` }} />
                </div>
              </div>
            </div>
          </div>

          {/* Macro-Regions Quick Table */}
          <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-hud-accent" /> Impacto por Macro-Región Logística
              </h4>
              <button
                type="button"
                onClick={() => setSubView('regiones')}
                className="text-[10px] font-mono text-hud-accent hover:underline cursor-pointer"
              >
                Ver por ciudad →
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono tabular-nums">
                <thead className="text-[#476a8a] border-b border-sky-950/50 uppercase">
                  <tr>
                    <th className="py-2 text-left">Macro-Región</th>
                    <th className="py-2 text-right">Órd.</th>
                    <th className="py-2 text-right">Venta Facturada</th>
                    <th className="py-2 text-right">% Part. Venta</th>
                    <th className="py-2 text-right">Flete</th>
                    <th className="py-2 text-right">% Part. Flete</th>
                    <th className="py-2 text-right">% Imp. Flete</th>
                    <th className="py-2 text-right">Anulado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/60 text-slate-300">
                  {annual.macroRegions.map((r, idx) => (
                    <tr key={idx} className="hover:bg-slate-900/30">
                      <td className="py-2 font-bold text-white">{r.name}</td>
                      <td className="py-2 text-right">{r.ordersCount}</td>
                      <td className="py-2 text-right text-emerald-400 font-bold">{fmtCOP(r.ventaFacturada)}</td>
                      <td className="py-2 text-right text-cyan-300 font-bold">{fmtPct(r.pctPartVenta)}</td>
                      <td className="py-2 text-right">{fmtCOP(r.flete)}</td>
                      <td className="py-2 text-right text-slate-300">{fmtPct(r.pctPartFlete)}</td>
                      <td className="py-2 text-right">
                        <span className={r.pctImpactoFlete > 12 ? 'text-rose-400 font-bold' : r.pctImpactoFlete > 10 ? 'text-amber-400 font-bold' : 'text-emerald-400'}>
                          {fmtPct(r.pctImpactoFlete)}
                        </span>
                      </td>
                      <td className="py-2 text-right text-rose-400">{fmtCOP(r.anuladosValor)}</td>
                    </tr>
                  ))}
                  {annual.macroRegions.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-500">Sin movimientos regionales en este período.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Two-Column Preview: Top 5 Clients + Carriers */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Top 5 Clientes */}
            <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-emerald-400" /> Top 5 Clientes (Impacto Venta & Flete)
                </h4>
                <button
                  type="button"
                  onClick={() => setSubView('clientes')}
                  className="text-[10px] font-mono text-hud-accent hover:underline cursor-pointer"
                >
                  Ver todos ({annual.clients.length}) →
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[10.5px] font-mono tabular-nums">
                  <thead className="text-[#476a8a] border-b border-sky-950/50 uppercase">
                    <tr>
                      <th className="py-1.5 text-left">Cliente</th>
                      <th className="py-1.5 text-right">Venta</th>
                      <th className="py-1.5 text-right">% Venta</th>
                      <th className="py-1.5 text-right">% Flete</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/60 text-slate-300">
                    {annual.clients.slice(0, 5).map((c, idx) => (
                      <tr key={idx}>
                        <td className="py-2 text-white font-semibold max-w-[180px] truncate" title={c.name}>{c.name}</td>
                        <td className="py-2 text-right text-emerald-400">{fmtCOP(c.ventaFacturada)}</td>
                        <td className="py-2 text-right text-cyan-300 font-bold">{fmtPct(c.pctPartVenta)}</td>
                        <td className="py-2 text-right">{fmtPct(c.pctImpactoFlete)}</td>
                      </tr>
                    ))}
                    {annual.clients.length === 0 && (
                      <tr><td colSpan={4} className="py-4 text-center text-slate-500">Sin clientes registrados.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Transportadoras Preview */}
            <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5 text-amber-400" /> Impacto por Transportadora
                </h4>
                <button
                  type="button"
                  onClick={() => setSubView('transportadoras')}
                  className="text-[10px] font-mono text-hud-accent hover:underline cursor-pointer"
                >
                  Ver detalle ({annual.carriers.length}) →
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[10.5px] font-mono tabular-nums">
                  <thead className="text-[#476a8a] border-b border-sky-950/50 uppercase">
                    <tr>
                      <th className="py-1.5 text-left">Transportadora</th>
                      <th className="py-1.5 text-right">Flete</th>
                      <th className="py-1.5 text-right">% Gasto</th>
                      <th className="py-1.5 text-right">% s/ Venta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/60 text-slate-300">
                    {annual.carriers.slice(0, 5).map((t, idx) => (
                      <tr key={idx}>
                        <td className="py-2 text-white font-semibold max-w-[180px] truncate" title={t.name}>{t.name}</td>
                        <td className="py-2 text-right text-amber-300">{fmtCOP(t.fletePagado)}</td>
                        <td className="py-2 text-right text-cyan-300 font-bold">{fmtPct(t.pctPartFlete)}</td>
                        <td className="py-2 text-right">{fmtPct(t.pctImpactoFlete)}</td>
                      </tr>
                    ))}
                    {annual.carriers.length === 0 && (
                      <tr><td colSpan={4} className="py-4 text-center text-slate-500">Sin transportadoras registradas.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBVIEW: CLIENTES */}
      {subView === 'clientes' && (
        <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
          <div className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Users className="w-4 h-4 text-emerald-400" /> Impacto Porcentual por Cliente ({filteredClients.length})
          </div>
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-[11px] font-mono tabular-nums">
              <thead className="bg-[#030610] text-[#476a8a] border-b border-sky-950/50 uppercase sticky top-0">
                <tr>
                  <th className="p-2 text-left">Cliente</th>
                  <th className="p-2 text-right">Órd.</th>
                  <th className="p-2 text-right">Venta Facturada</th>
                  <th className="p-2 text-right">% Part. Venta</th>
                  <th className="p-2 text-right">Flete</th>
                  <th className="p-2 text-right">% Imp. Flete</th>
                  <th className="p-2 text-right">Peso (Kg)</th>
                  <th className="p-2 text-right">Anulado</th>
                  <th className="p-2 text-right">% Anul.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/60 text-slate-300">
                {filteredClients.map((c, idx) => (
                  <tr key={idx} className="hover:bg-slate-900/30">
                    <td className="p-2 font-bold text-white">{c.name}</td>
                    <td className="p-2 text-right">{c.ordersCount}</td>
                    <td className="p-2 text-right text-emerald-400 font-bold">{fmtCOP(c.ventaFacturada)}</td>
                    <td className="p-2 text-right text-cyan-300 font-bold">{fmtPct(c.pctPartVenta)}</td>
                    <td className="p-2 text-right">{fmtCOP(c.flete)}</td>
                    <td className="p-2 text-right">
                      <span className={c.pctImpactoFlete > 12 ? 'text-rose-400 font-bold' : c.pctImpactoFlete > 10 ? 'text-amber-400 font-bold' : 'text-emerald-400'}>
                        {fmtPct(c.pctImpactoFlete)}
                      </span>
                    </td>
                    <td className="p-2 text-right">{Math.round(c.pesoKg).toLocaleString('es-CO')}</td>
                    <td className="p-2 text-right text-rose-400">{fmtCOP(c.anuladosValor)}</td>
                    <td className="p-2 text-right text-rose-300">{fmtPct(c.pctAnuladoCliente)}</td>
                  </tr>
                ))}
                {filteredClients.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-slate-500">No hay clientes que coincidan con el filtro.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBVIEW: REGIONES & CIUDADES */}
      {subView === 'regiones' && (
        <div className="space-y-4">
          <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
            <div className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-hud-accent" /> Consolidado por Macro-Región
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono tabular-nums">
                <thead className="bg-[#030610] text-[#476a8a] border-b border-sky-950/50 uppercase">
                  <tr>
                    <th className="p-2 text-left">Macro-Región</th>
                    <th className="p-2 text-right">Órd.</th>
                    <th className="p-2 text-right">Venta Facturada</th>
                    <th className="p-2 text-right">% Part. Venta</th>
                    <th className="p-2 text-right">Flete</th>
                    <th className="p-2 text-right">% Part. Flete</th>
                    <th className="p-2 text-right">% Imp. Flete</th>
                    <th className="p-2 text-right">Toneladas</th>
                    <th className="p-2 text-right">Anulado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/60 text-slate-300">
                  {annual.macroRegions.map((r, idx) => (
                    <tr key={idx} className="hover:bg-slate-900/30">
                      <td className="p-2 font-bold text-white">{r.name}</td>
                      <td className="p-2 text-right">{r.ordersCount}</td>
                      <td className="p-2 text-right text-emerald-400 font-bold">{fmtCOP(r.ventaFacturada)}</td>
                      <td className="p-2 text-right text-cyan-300 font-bold">{fmtPct(r.pctPartVenta)}</td>
                      <td className="p-2 text-right">{fmtCOP(r.flete)}</td>
                      <td className="p-2 text-right">{fmtPct(r.pctPartFlete)}</td>
                      <td className="p-2 text-right">{fmtPct(r.pctImpactoFlete)}</td>
                      <td className="p-2 text-right">{r.toneladas.toFixed(2)} T</td>
                      <td className="p-2 text-right text-rose-400">{fmtCOP(r.anuladosValor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
            <div className="text-xs font-mono font-bold text-white uppercase tracking-wider">
              Desglose por Ciudad Destino ({filteredCities.length})
            </div>
            <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full text-[11px] font-mono tabular-nums">
                <thead className="bg-[#030610] text-[#476a8a] border-b border-sky-950/50 uppercase sticky top-0">
                  <tr>
                    <th className="p-2 text-left">Ciudad</th>
                    <th className="p-2 text-left">Macro-Región</th>
                    <th className="p-2 text-right">Órd.</th>
                    <th className="p-2 text-right">Venta Facturada</th>
                    <th className="p-2 text-right">% Venta</th>
                    <th className="p-2 text-right">Flete</th>
                    <th className="p-2 text-right">% Flete</th>
                    <th className="p-2 text-right">% Imp. Flete</th>
                    <th className="p-2 text-right">Ton</th>
                    <th className="p-2 text-right">Anulado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/60 text-slate-300">
                  {filteredCities.map((c, idx) => (
                    <tr key={idx} className="hover:bg-slate-900/30">
                      <td className="p-2 font-bold text-white">{c.name}</td>
                      <td className="p-2 text-slate-400">{c.macroRegion}</td>
                      <td className="p-2 text-right">{c.ordersCount}</td>
                      <td className="p-2 text-right text-emerald-400 font-bold">{fmtCOP(c.ventaFacturada)}</td>
                      <td className="p-2 text-right text-cyan-300 font-bold">{fmtPct(c.pctPartVenta)}</td>
                      <td className="p-2 text-right">{fmtCOP(c.flete)}</td>
                      <td className="p-2 text-right">{fmtPct(c.pctPartFlete)}</td>
                      <td className="p-2 text-right">{fmtPct(c.pctImpactoFlete)}</td>
                      <td className="p-2 text-right">{c.toneladas.toFixed(2)} T</td>
                      <td className="p-2 text-right text-rose-400">{fmtCOP(c.anuladosValor)}</td>
                    </tr>
                  ))}
                  {filteredCities.length === 0 && (
                    <tr>
                      <td colSpan={10} className="p-6 text-center text-slate-500">Sin ciudades coincidentes.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBVIEW: TRANSPORTADORAS */}
      {subView === 'transportadoras' && (
        <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
          <div className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Truck className="w-4 h-4 text-amber-400" /> Impacto y Eficiencia por Transportadora ({filteredCarriers.length})
          </div>
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-[11px] font-mono tabular-nums">
              <thead className="bg-[#030610] text-[#476a8a] border-b border-sky-950/50 uppercase sticky top-0">
                <tr>
                  <th className="p-2 text-left">Transportadora</th>
                  <th className="p-2 text-right">Desp.</th>
                  <th className="p-2 text-right">Venta Transportada</th>
                  <th className="p-2 text-right">% Part. Venta</th>
                  <th className="p-2 text-right">Flete Pagado</th>
                  <th className="p-2 text-right">% Part. Flete</th>
                  <th className="p-2 text-right">% Imp. Flete</th>
                  <th className="p-2 text-right">Costo / Kg</th>
                  <th className="p-2 text-right">Anul.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/60 text-slate-300">
                {filteredCarriers.map((t, idx) => (
                  <tr key={idx} className="hover:bg-slate-900/30">
                    <td className="p-2 font-bold text-white">{t.name}</td>
                    <td className="p-2 text-right">{t.ordersCount}</td>
                    <td className="p-2 text-right text-emerald-400">{fmtCOP(t.ventaTransportada)}</td>
                    <td className="p-2 text-right text-slate-300">{fmtPct(t.pctPartVenta)}</td>
                    <td className="p-2 text-right text-amber-300 font-bold">{fmtCOP(t.fletePagado)}</td>
                    <td className="p-2 text-right text-cyan-300 font-bold">{fmtPct(t.pctPartFlete)}</td>
                    <td className="p-2 text-right">
                      <span className={t.pctImpactoFlete > 12 ? 'text-rose-400 font-bold' : t.pctImpactoFlete > 10 ? 'text-amber-400 font-bold' : 'text-emerald-400 font-bold'}>
                        {fmtPct(t.pctImpactoFlete)}
                      </span>
                    </td>
                    <td className="p-2 text-right">{fmtCOP(t.costoPorKg)}</td>
                    <td className="p-2 text-right text-rose-400">{t.anuladosCount}</td>
                  </tr>
                ))}
                {filteredCarriers.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-slate-500">Sin transportadoras registradas.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBVIEW: EMPLEADOS (DUAL: LOGISTICA + TIENDA INTERNA) */}
      {subView === 'empleados' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px] font-mono">
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3.5 space-y-1">
              <div className="text-[10px] text-slate-400 uppercase">Despachos Empleados (Logística)</div>
              <div className="text-base font-extrabold text-white tabular-nums">{fmtCOP(annual.empLogVenta)}</div>
              <div className="text-slate-400">
                <strong className="text-white">{annual.empLogCount}</strong> despachos ·{' '}
                <strong className="text-cyan-300">{fmtPct(annual.empLogPctSobreLogistica)}</strong> s/ venta logística ·{' '}
                <span className="text-rose-400">{annual.empLogAnuladoCount} anulados</span>
              </div>
            </div>

            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3.5 space-y-1">
              <div className="text-[10px] text-slate-400 uppercase">Tienda Interna Empleados</div>
              <div className="text-base font-extrabold text-cyan-300 tabular-nums">{fmtCOP(annual.empStoreTotal)}</div>
              <div className="text-slate-400">
                <strong className="text-white">{annual.empStoreCount}</strong> pedidos ({annual.empStoreUniqueCount} colab.) · Base{' '}
                {fmtCOP(annual.empStoreSubtotal)} + IVA {fmtCOP(annual.empStoreIva)}
              </div>
            </div>

            <div className="bg-slate-950/60 border border-cyan-500/35 rounded-lg p-3.5 space-y-1">
              <div className="text-[10px] text-cyan-300 uppercase font-bold">Total Consolidado Empleados</div>
              <div className="text-base font-extrabold text-emerald-400 tabular-nums">{fmtCOP(annual.empConsolidadoTotal)}</div>
              <div className="text-slate-400">
                Tienda s/ Consolidado: <strong className="text-white">{fmtPct(annual.empStorePctSobreConsolidado)}</strong> · Total s/ Consolidado:{' '}
                <strong className="text-cyan-300">{fmtPct(annual.empPctSobreConsolidado)}</strong>
              </div>
            </div>
          </div>

          <div className="bg-slate-950/50 border border-slate-800/80 rounded-lg p-4 space-y-3">
            <div className="text-xs font-mono font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
              <UserCheck className="w-4 h-4 text-cyan-400" /> Desglose Individual de Empleados ({filteredEmployees.length})
            </div>
            <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
              <table className="w-full text-[11px] font-mono tabular-nums">
                <thead className="bg-[#030610] text-[#476a8a] border-b border-sky-950/50 uppercase sticky top-0">
                  <tr>
                    <th className="p-2 text-left">Colaborador</th>
                    <th className="p-2 text-left">Cédula</th>
                    <th className="p-2 text-left">Canal</th>
                    <th className="p-2 text-right">Logística ($)</th>
                    <th className="p-2 text-right">Tienda Int. ($)</th>
                    <th className="p-2 text-right">Total ($)</th>
                    <th className="p-2 text-right">% s/ Empleados</th>
                    <th className="p-2 text-right">% s/ Consolidado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/60 text-slate-300">
                  {filteredEmployees.map((e, idx) => (
                    <tr key={idx} className="hover:bg-slate-900/30">
                      <td className="p-2 font-bold text-white">{e.name}</td>
                      <td className="p-2 text-slate-400">{e.cedula || '---'}</td>
                      <td className="p-2 text-cyan-300">{e.canal}</td>
                      <td className="p-2 text-right">{fmtCOP(e.ventaLogistica)}</td>
                      <td className="p-2 text-right text-emerald-300">{fmtCOP(e.totalTienda)}</td>
                      <td className="p-2 text-right font-bold text-white">{fmtCOP(e.totalVenta)}</td>
                      <td className="p-2 text-right text-cyan-300 font-bold">{fmtPct(e.pctSobreEmp)}</td>
                      <td className="p-2 text-right text-slate-300">{fmtPct(e.pctSobreConsolidado)}</td>
                    </tr>
                  ))}
                  {filteredEmployees.length === 0 && (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-slate-500">Sin registros de empleados en este período.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBVIEW: ANULADOS */}
      {subView === 'anulados' && (
        <div className="bg-slate-950/50 border border-rose-500/25 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-mono font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
              <Ban className="w-4 h-4" /> Detalle Completo de Órdenes Anuladas ({filteredCancelled.length})
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              Total Anulado: <strong className="text-rose-400">{fmtCOP(annual.totalAnuladoValor)}</strong> ({fmtPct(annual.anuladoPctSobreBruto)} sobre bruto)
            </div>
          </div>
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-[11px] font-mono tabular-nums">
              <thead className="bg-[#030610] text-[#476a8a] border-b border-sky-950/50 uppercase sticky top-0">
                <tr>
                  <th className="p-2 text-left">PV</th>
                  <th className="p-2 text-left">Fecha</th>
                  <th className="p-2 text-left">Cliente</th>
                  <th className="p-2 text-left">Ciudad</th>
                  <th className="p-2 text-right">Cajas</th>
                  <th className="p-2 text-right">Peso (Kg)</th>
                  <th className="p-2 text-right">Valor Anulado</th>
                  <th className="p-2 text-left">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/60 text-slate-300">
                {filteredCancelled.map((a, idx) => (
                  <tr key={a.id || idx} className="hover:bg-slate-900/30">
                    <td className="p-2 font-bold text-white">{a.pv}</td>
                    <td className="p-2 text-slate-400">{a.fecha || '---'}</td>
                    <td className="p-2 text-white">{a.cliente}</td>
                    <td className="p-2 text-slate-400">{a.ciudad}</td>
                    <td className="p-2 text-right">{a.cajas}</td>
                    <td className="p-2 text-right">{Math.round(a.peso).toLocaleString('es-CO')}</td>
                    <td className="p-2 text-right font-bold text-rose-400">{fmtCOP(a.venta)}</td>
                    <td className="p-2 text-slate-300 max-w-[240px] truncate" title={a.motivo}>{a.motivo}</td>
                  </tr>
                ))}
                {filteredCancelled.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-6 text-center text-emerald-400">
                      0 órdenes anuladas en el período seleccionado.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
