import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, IconButton, Tooltip, useMediaQuery, useTheme,
  Menu, MenuItem, ListItemIcon, TextField, InputAdornment, Paper, Divider, Chip
} from '@mui/material'
import { DataGrid, type GridColDef, type GridRowSelectionModel } from '@mui/x-data-grid'
import AddIcon from '@mui/icons-material/Add'
import SearchIcon from '@mui/icons-material/SearchOutlined'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import TerminalIcon from '@mui/icons-material/TerminalOutlined'
import PlayIcon from '@mui/icons-material/PlayArrowOutlined'
import StopIcon from '@mui/icons-material/StopOutlined'
import RestartIcon from '@mui/icons-material/RestartAltOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import PauseIcon from '@mui/icons-material/PauseCircleOutlined'
import ResumeIcon from '@mui/icons-material/PlayCircleOutlined'
import HubIcon from '@mui/icons-material/HubOutlined'
import HistoryIcon from '@mui/icons-material/HistoryOutlined'
import RefreshIcon from '@mui/icons-material/RefreshOutlined'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import { vmsApi, type Vm } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { VmStateIcon } from '../dashboard/VmStateIcon'
import { forgetVm } from '../dashboard/recentVms'
import { conCola } from '../../shared/conCola'
import { OS_LABEL, REFRESCO_ESTADO_MS } from '../../shared/constants'
import { openConsoleWindow } from './consoleWindow'
import { errorMessage } from '../../shared/errorMessage'
import { useToast } from '../../shared/useToast'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { EmptyState } from '../../shared/EmptyState'
import { gb } from '../../shared/format'
import { useUnidadDePrecio } from '../../shared/useUnidadDePrecio'
import { qk } from '../../shared/queryKeys'
import { useWindowFocused, useAlRecuperarFoco } from '../../shared/useWindowFocused'
import { useT } from '../../i18n/t'

export function VmListPage () {
  const t = useT()
  const { precio, corta, valor } = useUnidadDePrecio()
  const navigate = useNavigate()
  const theme = useTheme()
  const isMobile = useMediaQuery(theme.breakpoints.down('md'))
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const qc = useQueryClient()

  const [search, setSearch] = useState('')
  const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null)
  const [menuVm, setMenuVm] = useState<Vm | null>(null)
  const [deleteVm, setDeleteVm] = useState<Vm | null>(null)
  const [suspendVm, setSuspendVm] = useState<Vm | null>(null)
  const [selection, setSelection] = useState<GridRowSelectionModel>([])
  const { setToast, toast } = useToast()
  const [error, setError] = useState<string | null>(null)

  // `useWindowFocused` y no solo el pausado de react-query: este sondeo mide
  // FOCO, no visibilidad. La consola se abre con `window.open` encima de esta
  // pantalla y las dos ventanas cuentan como visibles, asi que sin esto el host
  // recibiria el doble de trabajo mirando una sola.
  const enfocado = useWindowFocused()

  const query = useQuery({
    queryKey: qk.vms,
    queryFn: () => vmsApi.list({ limit: 100 }),
    refetchInterval: enfocado ? REFRESCO_ESTADO_MS : false
  })

  // Al volver de otra ventana, ponerse al día YA en vez de esperar el próximo
  // intervalo: se vuelve justamente para ver si algo cambió.
  useAlRecuperarFoco(() => { void qc.invalidateQueries({ queryKey: qk.vms }) })

  const invalidate = () => qc.invalidateQueries({ queryKey: qk.vms })
  const onError = (e: unknown) => setError(errorMessage(e, t('vms.errors.actionFailed')))

  const power = useMutation({
    mutationFn: ({ id, action }: { id: number, action: 'start' | 'shutdown' | 'reboot' }) => {
      if (action === 'start') return vmsApi.start(id)
      if (action === 'shutdown') return vmsApi.shutdown(id)
      return vmsApi.reboot(id)
    },
    onSuccess: () => { setError(null); invalidate(); setToast(t('vms.list.actionDone')) },
    onError
  })
  const remove = useMutation({
    mutationFn: (id: number) => vmsApi.remove(id),
    // El segundo argumento son las variables de la mutación: el id que se borró.
    onSuccess: (_data, id) => { forgetVm(id); setDeleteVm(null); invalidate(); setToast(t('vms.toast.deleted')) },
    onError
  })
  const suspend = useMutation({
    mutationFn: ({ id, suspended }: { id: number, suspended: boolean }) =>
      suspended ? vmsApi.resume(id) : vmsApi.suspend(id),
    onSuccess: (_d, v) => { setSuspendVm(null); invalidate(); setToast(v.suspended ? t('vms.toast.resumedShort') : t('vms.toast.suspended')) },
    onError
  })

  const canCreate = hasPermission('vms.create')
  const canPower = hasPermission('vms.power.own') || hasPermission('vms.power.all')
  const canDelete = hasPermission('vms.delete.own') || hasPermission('vms.delete.all')
  const canSuspend = hasPermission('vms.suspend')
  const canAudit = hasPermission('audit.read')

  const rows = useMemo(() => {
    const all = query.data?.data || []
    if (!search.trim()) return all
    const q = search.toLowerCase()
    return all.filter((v) =>
      v.name.toLowerCase().includes(q) ||
      (v.network.effective_ip || '').includes(q) ||
      (v.os_name || '').toLowerCase().includes(q) ||
      v.owner.email.toLowerCase().includes(q)
    )
  }, [query.data, search])

  /**
   * Cero VMs no es lo mismo que cero resultados: si el buscador filtró todo,
   * invitar a «crear la primera» teniendo diez sería absurdo. Y se pide
   * `isSuccess` para que la tarjeta no aparezca mientras carga ni cuando la
   * consulta falló — de eso ya avisa el `ErrorAlert` de arriba.
   */
  const sinMaquinas = query.isSuccess && (query.data?.data.length ?? 0) === 0

  // Al quedarse sin máquinas se esconde el buscador, pero su texto sobreviviría
  // en el estado: crear la siguiente VM devolvería la tabla ya filtrada por algo
  // que el usuario no puede ver ni borrar.
  useEffect(() => {
    if (sinMaquinas && search) setSearch('')
  }, [sinMaquinas, search])

  const columns: GridColDef<Vm>[] = useMemo(() => [
    {
      field: 'last_known_state',
      headerName: t('vms.columns.state'),
      width: 80,
      align: 'center',
      headerAlign: 'center',
      sortable: false,
      renderCell: (p) => (
        <Stack alignItems="center" justifyContent="center" sx={{ height: '100%' }}>
          <VmStateIcon vm={p.row} />
        </Stack>
      )
    },
    {
      field: 'name',
      headerName: t('vms.columns.name'),
      flex: 1,
      minWidth: 150,
      renderCell: (p) => (
        <Box sx={{ lineHeight: 1.3, py: 0.5 }}>
          <Typography variant="body2" color="primary" fontWeight={500}>{p.row.name}</Typography>
          <Typography variant="caption" color="text.secondary">{p.row.template?.name || t('vms.list.noTemplate')}</Typography>
        </Box>
      )
    },
    {
      field: 'os_family',
      headerName: t('vms.columns.os'),
      width: 160,
      valueGetter: (_v, row) => row.os_name || OS_LABEL[row.os_family] || row.os_family
    },
    {
      field: 'ip',
      headerName: t('vms.detail.ipAddress'),
      width: 150,
      valueGetter: (_v, row) => row.network.effective_ip || '—',
      renderCell: (p) => <code style={{ fontSize: 12 }}>{p.value}</code>
    },
    {
      field: 'specs',
      headerName: t('common.resources'),
      width: 170,
      valueGetter: (_v, row) => `${row.vcpus} vCPU · ${gb(row.memory_mb)} GB · ${row.disk_gb} GB`
    },
    { field: 'owner', headerName: t('vms.columns.owner'), width: 200, valueGetter: (_v, row) => row.owner.email },
    {
      field: 'hourly_rate',
      headerName: t('vms.columns.cost'),
      width: 130,
      // En la unidad de venta del panel. Va `valor()` y no el texto formateado
      // porque el ordenamiento de la columna necesita un número; el texto lo
      // pone la celda.
      valueGetter: (_v, row) => (row.billing_exempt ? -1 : valor(row.hourly_rate)),
      renderCell: (p) => (p.row.billing_exempt
        ? <Chip size="small" variant="outlined" color="success" label={t('vms.list.noCharge')} />
        // El sufijo sale del catálogo y ya no es un «/mes» escrito en el JSX,
        // que era el único texto de esta pantalla fuera de i18n.
        : <Typography variant="body2">{precio(p.row.hourly_rate)}<Typography component="span" variant="caption" color="text.secondary">{corta}</Typography></Typography>)
    },
    {
      field: 'actions',
      headerName: '',
      width: 110,
      sortable: false,
      filterable: false,
      align: 'right',
      headerAlign: 'right',
      renderCell: (p) => {
        const running = (p.row.live_state || p.row.last_known_state) === 'running'
        return (
          <Stack direction="row" spacing={0}>
            <Tooltip title={running ? t('vms.actions.console') : t('vms.list.vmIsOff')}>
              <span>
                <IconButton size="small" disabled={!running}
                  onClick={(e) => { e.stopPropagation(); openConsoleWindow(p.row.id, 'console') }}>
                  <TerminalIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <IconButton size="small" onClick={(e) => { e.stopPropagation(); setMenuVm(p.row); setMenuAnchor(e.currentTarget) }}>
              <MoreVertIcon fontSize="small" />
            </IconButton>
          </Stack>
        )
      }
    }
  ], [])

  const menuRunning = menuVm ? (menuVm.live_state || menuVm.last_known_state) === 'running' : false

  /**
   * Acciones en lote. Se disparan una mutación por VM en vez de un endpoint de
   * lote porque no existe: el backend expone las acciones de a una, y con el
   * volumen que maneja el panel (decenas de VMs, no miles) no vale inventarlo.
   *
   * De a cuatro y no todas juntas: cada arranque encadena procesos `virsh` y una
   * espera al agente del huésped, así que «seleccionar todo» era una avalancha
   * contra el host por un solo clic.
   */
  function bulk (action: 'start' | 'shutdown' | 'reboot') {
    const ids = selection.map(Number)
    setSelection([])
    void conCola(ids.map((id) => () => power.mutateAsync({ id, action })))
  }

  return (
    <Box>
      <PageHeader title={t('vms.list.title')}>
        {/* Sin una sola máquina no hay nada que buscar ni que actualizar: queda
            el botón de alta, que es lo único que se puede hacer en ese estado. */}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          {!sinMaquinas && (
            <TextField
              placeholder={t('vms.list.search')}
              value={search} onChange={(e) => setSearch(e.target.value)}
              slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
            />
          )}
          {!sinMaquinas && (
            <Tooltip title={t('common.actions.refresh')}>
              <IconButton onClick={() => invalidate()} aria-label={t('common.a11y.refresh')}><RefreshIcon /></IconButton>
            </Tooltip>
          )}
          {canCreate && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/vms/new')}>{t('vms.list.create')}</Button>
          )}
        </Stack>
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {/* Barra de acciones en lote: aparece sólo con algo seleccionado, como la
          de la consola de Google Cloud. */}
      {selection.length > 0 && canPower && (
        <Paper variant="outlined" sx={{ mb: 1, px: 2, py: 1, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ mr: 1 }}>
            {selection.length} seleccionada{selection.length === 1 ? '' : 's'}
          </Typography>
          <Divider orientation="vertical" flexItem />
          <Button size="small" startIcon={<PlayIcon />} onClick={() => bulk('start')}>{t('vms.actions.start')}</Button>
          <Button size="small" startIcon={<StopIcon />} onClick={() => bulk('shutdown')}>{t('vms.actions.stop')}</Button>
          <Button size="small" startIcon={<RestartIcon />} onClick={() => bulk('reboot')}>{t('vms.actions.reboot')}</Button>
        </Paper>
      )}

      {sinMaquinas
        ? (
          <EmptyState
            icon={<DnsIcon />}
            title={t('vms.list.empty')}
            action={canCreate && (
              <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/vms/new')}>
                {t('vms.list.createFirst')}
              </Button>
            )}
          >
            {t('vms.list.emptyHelp')}
          </EmptyState>
          )
        : (
          <DataGrid
            rows={rows}
            columns={columns}
            loading={query.isLoading}
            autoHeight
            rowHeight={58}
            checkboxSelection={canPower}
            disableRowSelectionOnClick
            rowSelectionModel={selection}
            onRowSelectionModelChange={setSelection}
            onRowClick={(p) => navigate(`/vms/${p.row.id}`)}
            columnVisibilityModel={isMobile ? { specs: false, owner: false, os_family: false, hourly_rate: false } : {}}
            initialState={{ pagination: { paginationModel: { pageSize: 25 } } }}
            sx={{ bgcolor: 'background.paper', '& .MuiDataGrid-row': { cursor: 'pointer' } }}
            localeText={{ noRowsLabel: t('vms.list.noMatch') }}
          />
          )}

      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}>
        <MenuItem onClick={() => { navigate(`/vms/${menuVm!.id}`); setMenuAnchor(null) }}>{t('vms.list.detail')}</MenuItem>
        {canPower && !menuRunning && (
          <MenuItem disabled={menuVm?.admin_suspended}
            onClick={() => { power.mutate({ id: menuVm!.id, action: 'start' }); setMenuAnchor(null) }}>
            <ListItemIcon><PlayIcon fontSize="small" /></ListItemIcon> {t('vms.actions.start')}
          </MenuItem>
        )}
        {canPower && menuRunning && [
          <MenuItem key="stop" onClick={() => { power.mutate({ id: menuVm!.id, action: 'shutdown' }); setMenuAnchor(null) }}>
            <ListItemIcon><StopIcon fontSize="small" /></ListItemIcon> {t('vms.actions.stop')}
          </MenuItem>,
          <MenuItem key="reboot" onClick={() => { power.mutate({ id: menuVm!.id, action: 'reboot' }); setMenuAnchor(null) }}>
            <ListItemIcon><RestartIcon fontSize="small" /></ListItemIcon> {t('vms.actions.reboot')}
          </MenuItem>
        ]}
        {canSuspend && (
          <MenuItem onClick={() => { setSuspendVm(menuVm); setMenuAnchor(null) }}>
            <ListItemIcon>
              {menuVm?.admin_suspended ? <ResumeIcon fontSize="small" /> : <PauseIcon fontSize="small" />}
            </ListItemIcon>
            {menuVm?.admin_suspended ? t('vms.actions.resume') : t('vms.actions.suspend')}
          </MenuItem>
        )}
        <Divider />
        <MenuItem onClick={() => { navigate(`/vms/${menuVm!.id}?tab=network`); setMenuAnchor(null) }}>
          <ListItemIcon><HubIcon fontSize="small" /></ListItemIcon> {t('vms.list.viewNetwork')}
        </MenuItem>
        {canAudit && (
          <MenuItem onClick={() => { navigate(`/admin/audit?target=vm&id=${menuVm!.id}`); setMenuAnchor(null) }}>
            <ListItemIcon><HistoryIcon fontSize="small" /></ListItemIcon> {t('vms.list.viewLogs')}
          </MenuItem>
        )}
        {canDelete && [
          <Divider key="div" />,
          <MenuItem key="del" onClick={() => { setDeleteVm(menuVm); setMenuAnchor(null) }} sx={{ color: 'error.main' }}>
            <ListItemIcon><DeleteIcon fontSize="small" color="error" /></ListItemIcon> {t('common.actions.delete')}
          </MenuItem>
        ]}
      </Menu>

      <ConfirmDialog
        open={Boolean(deleteVm)}
        title={t('vms.actions.delete')}
        confirmText={deleteVm?.name}
        confirmLabel={t('vms.actions.deleteConfirm')}
        loading={remove.isPending}
        message={<>{t('vms.delete.bodyList')} <b>{t('vms.actions.deleteWarning')}</b> {t('vms.list.ipReturns')}</>}
        onConfirm={() => remove.mutate(deleteVm!.id)}
        onClose={() => setDeleteVm(null)}
      />

      <ConfirmDialog
        open={Boolean(suspendVm)}
        title={suspendVm?.admin_suspended ? t('vms.actions.resumeVm') : t('vms.suspend.title')}
        confirmLabel={suspendVm?.admin_suspended ? t('vms.actions.resume') : t('vms.actions.suspend')}
        // Reanudar no destruye nada: no corresponde el botón rojo.
        destructive={!suspendVm?.admin_suspended}
        loading={suspend.isPending}
        message={suspendVm?.admin_suspended
          ? <>{t('vms.list.resumeBody', { name: suspendVm?.name || '' })}</>
          : <>{t('vms.list.suspendBody', { name: suspendVm?.name || '' })}</>}
        onConfirm={() => suspend.mutate({ id: suspendVm!.id, suspended: Boolean(suspendVm!.admin_suspended) })}
        onClose={() => setSuspendVm(null)}
      />

      {toast}
    </Box>
  )
}
