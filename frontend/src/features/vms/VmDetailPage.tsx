import { useEffect, useState } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Tabs, Tab, Card, CardContent, Chip, Button, Stack, Grid2 as Grid,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, MenuItem, IconButton,
  Alert, CircularProgress, Tooltip, Dialog, DialogTitle, DialogContent, DialogActions,
  Switch, FormControlLabel, LinearProgress
, alpha } from '@mui/material'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import TerminalIcon from '@mui/icons-material/TerminalOutlined'
import PlayIcon from '@mui/icons-material/PlayArrowOutlined'
import StopIcon from '@mui/icons-material/StopOutlined'
import PowerIcon from '@mui/icons-material/PowerSettingsNewOutlined'
import RestartIcon from '@mui/icons-material/RestartAltOutlined'
import PauseIcon from '@mui/icons-material/PauseCircleOutlined'
import SwapIcon from '@mui/icons-material/SwapHorizOutlined'
import LayersIcon from '@mui/icons-material/LayersOutlined'
import BuildIcon from '@mui/icons-material/BuildOutlined'
import ReinstallIcon from '@mui/icons-material/SettingsBackupRestoreOutlined'
import KeyIcon from '@mui/icons-material/VpnKeyOutlined'
import TuneIcon from '@mui/icons-material/TuneOutlined'
import SearchIcon from '@mui/icons-material/ManageSearchOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import CpuIcon from '@mui/icons-material/MemoryOutlined'
import RamIcon from '@mui/icons-material/DeveloperBoardOutlined'
import DiskIcon from '@mui/icons-material/StorageOutlined'
import AlbumIcon from '@mui/icons-material/AlbumOutlined'
import { vmsApi, usersApi, ipPoolApi, MAX_PAGE_LIMIT } from '../../api/endpoints'
import { ApiError } from '../../api/client'
import { useAuthStore } from '../../auth/store'
import { PrepareTemplateDialog } from './PrepareTemplateDialog'
import { PublishTemplateDialog } from './PublishTemplateDialog'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { CredentialsBanner } from './CredentialsBanner'
import { EditVmDialog } from './EditVmDialog'
import { IsoMountDialog } from './IsoMountDialog'
import { useProvisioningStore } from './provisioningStore'
import { rememberVm, forgetVm } from '../dashboard/recentVms'
import { OS_LABEL, REFRESCO_ESTADO_MS } from '../../shared/constants'
import { openConsoleWindow } from './consoleWindow'
import { useWindowFocused, useAlRecuperarFoco } from '../../shared/useWindowFocused'
import { errorMessage } from '../../shared/errorMessage'
import { useToast } from '../../shared/useToast'
import { useUnidadDePrecio } from '../../shared/useUnidadDePrecio'
import { qk } from '../../shared/queryKeys'
import { useOperationMode } from '../../shared/useOperationMode'
import { vpcApi } from '../../api/endpoints'
import { useT } from '../../i18n/t'
import { useFormato } from '../../i18n/format'
import { Trans } from '../../i18n/Trans'

const TABS = ['overview', 'access', 'network', 'ports'] as const
type TabKey = typeof TABS[number]

/**
 * Cómo instalar el qemu-guest-agent en el sistema que se detectó.
 *
 * Se da el comando concreto y no un «instalá el guest agent» genérico: el
 * usuario que llega acá acaba de instalar un sistema a mano y lo que necesita es
 * poder copiar y pegar, no ponerse a buscar cómo se llama el paquete en su
 * distribución.
 *
 * La variante viene de `virt-inspector`, que usa el mismo vocabulario que las
 * plantillas: `ubuntu`, `debian` y `redhat-based` cubren todo lo que hay en la
 * biblioteca de ISOs del host.
 */
function comandoDelAgente (osFamily: string, variant: string | null): string {
  if (osFamily === 'windows') {
    // En una VM vacía el virtio-win.iso ya está montado en la segunda unidad, así
    // que el instalador está a mano y no hay nada que descargar.
    return 'Abrí la unidad de drivers (virtio-win) y ejecutá:\n  guest-agent\\qemu-ga-x86_64.msi'
  }
  if (variant === 'redhat-based') return 'sudo dnf install -y qemu-guest-agent\nsudo systemctl enable --now qemu-guest-agent'
  // Debian, Ubuntu y cualquier otro Linux: apt es lo que van a tener.
  return 'sudo apt update && sudo apt install -y qemu-guest-agent\nsudo systemctl enable --now qemu-guest-agent'
}

/**
 * Indicador de consumo: cuánto de lo asignado está usando la VM ahora.
 *
 * El porcentaje va dos veces —en el título y en grande abajo— porque cumplen
 * funciones distintas: arriba acompaña a los valores absolutos, que son los que
 * dejan decidir (5 de 8 GB), y abajo es el número que se lee de un vistazo al
 * barrer los tres recuadros.
 *
 * `value === null` es «no se sabe», y se dice: una VM apagada o sin guest agent
 * tiene que mostrar eso y no un 0%, que se leería como «no consume nada».
 */
function ConsumoTile ({ icon, label, detail, percent }: {
  icon: React.ReactNode
  label: string
  detail: string | null
  percent: number | null
}) {
  const t = useT()
  const sinDatos = percent === null
  return (
    <Card variant="outlined" sx={{ height: '100%', bgcolor: (t) => sinDatos ? t.palette.background.paper : alpha(t.palette.primary.main, 0.09), borderColor: (t) => sinDatos ? t.palette.divider : alpha(t.palette.primary.main, 0.22) }}>
      <CardContent>
        <Stack direction="row" spacing={2} alignItems="center">
          <Box sx={{
            width: 56, height: 56, borderRadius: 2, flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            bgcolor: (t) => sinDatos ? t.palette.action.hover : alpha(t.palette.primary.main, 0.22),
            color: sinDatos ? 'text.disabled' : 'primary.main'
          }}>
            {icon}
          </Box>
          <Box sx={{ minWidth: 0, flexGrow: 1 }}>
            <Typography variant="body2" sx={{ color: 'text.primary' }}>
              {label}{detail ? `: ${detail}` : ''}
              {!sinDatos && ` (${percent}%)`}
            </Typography>
            {/* Siempre `determinate`: una barra indeterminada animada estaría
                diciendo "esperá, ya viene", y acá el sin-datos suele ser
                permanente (VM apagada, guest agent que no responde). Se oculta
                pero ocupa su lugar, para que los tres recuadros no queden de
                alturas distintas. */}
            <LinearProgress
              variant="determinate"
              value={sinDatos ? 0 : Math.min(100, percent)}
              sx={{
                mt: 1, height: 6, borderRadius: 3,
                bgcolor: (t) => alpha(t.palette.primary.main, 0.15),
                visibility: sinDatos ? 'hidden' : 'visible'
              }}
            />
            {sinDatos
              ? <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('vms.detail.noDataInline')}</Typography>
              : <Typography variant="h6" sx={{ mt: 0.5, fontWeight: 400 }}>{percent}%</Typography>}
          </Box>
        </Stack>
      </CardContent>
    </Card>
  )
}



export function VmDetailPage () {
  const t = useT()
  const { precio, etiqueta, equivalencia } = useUnidadDePrecio()
  // Fecha y hora completas, no la corta: lo que la persona necesita saber es hasta
  // qué hora del día tiene para recargar.
  const { fecha: fechaDeBorrado } = useFormato()
  const { id } = useParams()
  const vmId = Number(id)
  const navigate = useNavigate()
  // La pestaña sale de la URL para que el menú de la lista pueda apuntar
  // directo a la de red ("Ver detalles de red") y para que el enlace se pueda
  // compartir. Sin esto habría que entrar y hacer un clic más.
  const [searchParams, setSearchParams] = useSearchParams()
  const paramTab = searchParams.get('tab') as TabKey | null
  const tab: TabKey = paramTab && TABS.includes(paramTab) ? paramTab : 'overview'
  const setTab = (next: TabKey) => setSearchParams(next === 'overview' ? {} : { tab: next }, { replace: true })
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const qc = useQueryClient()
  const ventanaEnfocada = useWindowFocused()

  const { setToast, toast } = useToast()
  const [actionError, setActionError] = useState<string | null>(null)

  // Credenciales del alta recién hecha, si las hay y son de ESTA VM. Viven solo
  // en memoria: al irse de esta ruta (lo maneja `useForgetCredentialsOnLeave`
  // en el AppShell) o al refrescar, se pierden para siempre.
  const creds = useProvisioningStore((s) => s.creds)
  const freshCreds = creds && creds.vmId === vmId ? creds : null
  const provisioning = useProvisioningStore()

  // El estado de la máquina se refresca solo: antes esta consulta no se repetía
  // nunca, así que el chip de estado y la fila "Estado" se quedaban con lo que
  // hubiera al abrir la pantalla aunque la VM se apagara delante del usuario.
  // Se frena con la ventana sin foco, igual que `usageQuery`.
  const vmQuery = useQuery({
    queryKey: qk.vm(vmId),
    queryFn: () => vmsApi.get(vmId),
    refetchInterval: ventanaEnfocada ? REFRESCO_ESTADO_MS : false
  })
  // Solo se pinta en la pestaña de Acceso, igual que `netQuery` y `portsQuery`:
  // pedirlo siempre le agregaba una consulta a cada apertura de VM, y el caso
  // mayoritario es quedarse en Resumen y no abrir esta pestaña nunca.
  const connQuery = useQuery({
    queryKey: [...qk.vm(vmId), 'connection'],
    queryFn: () => vmsApi.connection(vmId),
    enabled: tab === 'access'
  })
  const netQuery = useQuery({
    queryKey: [...qk.vm(vmId), 'netinfo'],
    queryFn: () => vmsApi.networkInfo(vmId),
    enabled: tab === 'network'
  })
  const portsQuery = useQuery({
    queryKey: [...qk.vm(vmId), 'ports'],
    queryFn: () => vmsApi.listPorts(vmId),
    enabled: tab === 'ports'
  })
  // A qué redes internas pertenece esta máquina. Solo en su solapa, como las
  // demás: es un dato de red y no vale la consulta en las otras tres.
  const vpcQuery = useQuery({
    queryKey: qk.vpcNetworksDeVm(vmId),
    queryFn: () => vpcApi.listNetworks(vmId),
    enabled: tab === 'network' && (hasPermission('vpc.read.own') || hasPermission('vpc.read.all'))
  })
  // El consumo cuesta un proceso externo en el host, así que se pide SOLO en la
  // pestaña que lo muestra. Los 5 s son lo que hace que el porcentaje de CPU
  // exista: sale de la diferencia entre dos lecturas, y con una sola el backend
  // devuelve `null`. Con 5 s la primera muestra útil llega enseguida y el
  // promedio sigue siendo representativo (a 30 s aplanaría los picos).
  //
  // Se corta con la ventana en segundo plano (ver `useWindowFocused`) y con la
  // VM apagada, que devuelve `null` en todo y no tiene nada que refrescar.
  const usageQuery = useQuery({
    queryKey: [...qk.vm(vmId), 'usage'],
    queryFn: () => vmsApi.usage(vmId),
    enabled: tab === 'overview',
    refetchInterval: (query) => {
      if (!ventanaEnfocada) return false
      if (query.state.data && !query.state.data.running) return false
      return 5000
    }
  })

  // Al volver de otra ventana, ponerse al día YA en vez de esperar el próximo
  // intervalo: se vuelve justamente para ver si algo cambió.
  useAlRecuperarFoco(() => { void qc.invalidateQueries({ queryKey: qk.vm(vmId) }) })

  // Alimenta el "Acceso rápido" del panel. Se registra recién cuando la VM
  // cargó, así se guarda el nombre junto al id y la tarjeta se dibuja sin
  // esperar a la API.
  const vmName = vmQuery.data?.name
  useEffect(() => {
    if (vmName) rememberVm(vmId, vmName)
  }, [vmId, vmName])

  // El otro lado: si la VM ya no existe, se cae de la lista. Cierra el círculo
  // para la tarjeta que quedó de un borrado hecho en otro navegador -- entrar
  // en ella es lo que la limpia.
  const vmMissing = vmQuery.error instanceof ApiError && vmQuery.error.status === 404
  useEffect(() => {
    if (vmMissing) forgetVm(vmId)
  }, [vmId, vmMissing])

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: qk.vm(vmId) })
    qc.invalidateQueries({ queryKey: qk.vms })
    // Editar cambia el tamaño de la VM, o sea el hierro comprometido del host.
    // Va acá y no solo en la mutación de edición porque `invalidate` es lo que
    // usan todas las acciones de la ficha, y de más no molesta.
    qc.invalidateQueries({ queryKey: qk.hostCapacity })
  }
  const onError = (e: unknown) => setActionError(errorMessage(e, t('vms.errors.actionFailed')))

  const powerAction = useMutation({
    mutationFn: (action: 'start' | 'shutdown' | 'poweroff' | 'reboot') => {
      if (action === 'start') return vmsApi.start(vmId)
      if (action === 'shutdown') return vmsApi.shutdown(vmId)
      if (action === 'poweroff') return vmsApi.poweroff(vmId)
      return vmsApi.reboot(vmId)
    },
    onSuccess: () => { setActionError(null); invalidate() },
    onError
  })

  const suspendMutation = useMutation({
    mutationFn: (reason: string) => vmsApi.suspend(vmId, reason || undefined),
    onSuccess: () => { setSuspendOpen(false); setActionError(null); invalidate(); setToast(t('vms.toast.suspended')) },
    onError
  })
  const resumeMutation = useMutation({
    mutationFn: () => vmsApi.resume(vmId),
    onSuccess: () => { setActionError(null); invalidate(); setToast(t('vms.toast.resumed')) },
    onError
  })
  const deleteMutation = useMutation({
    mutationFn: () => vmsApi.remove(vmId),
    onSuccess: () => {
      // Invalidar la caché no alcanza: el acceso rápido del panel vive en
      // `localStorage` y no se entera de nada por su cuenta.
      forgetVm(vmId)
      qc.invalidateQueries({ queryKey: qk.vms })
      qc.invalidateQueries({ queryKey: qk.hostCapacity })
      navigate('/vms')
    },
    onError
  })
  /**
   * Reinstalar reusa TODO el mecanismo del alta: la misma barra de progreso, el
   * mismo cartel de credenciales de una sola vez y el mismo correo. La única
   * diferencia real es que acá el id ya se conoce, así que la barra puede
   * arrancar a consultar el progreso mientras el POST está en vuelo.
   */
  const reinstallMutation = useMutation({
    onMutate: () => {
      setReinstallOpen(false)
      provisioning.startFor(vmId, vm!.name, 'reinstall')
    },
    mutationFn: () => vmsApi.reinstall(vmId, vm!.name),
    onSuccess: (r) => {
      invalidate()
      // Formatear una VM vacía no instala nada ni genera contraseña: no hay
      // progreso que seguir ni credenciales que mostrar. Adjuntar el trabajo
      // dejaba el «Reinstalando…» esperando un guest agent que no va a existir.
      if (!r.template) {
        provisioning.clear()
        setToast(t('vms.toast.formatted'))
        return
      }
      provisioning.attach({
        vmId: r.id,
        vmName: r.name,
        kind: 'reinstall',
        osFamily: r.template?.os_family || r.os_family,
        password: r.initial_password,
        username: r.initial_user,
        tienePublica: Boolean(r.network.ip_address),
        host: r.network.effective_ip,
        port: r.obfuscated_ssh_port ?? null
      })
      setToast(t('vms.toast.reinstalled'))
    },
    onError: (e) => { provisioning.fail(); onError(e) }
  })
  /**
   * Restablecer la contraseña reusa el cartel de credenciales de una sola vez:
   * es el mismo problema (mostrar un secreto que el panel no guarda) y ya está
   * resuelto ahí, con acuse obligatorio incluido. No abre el diálogo de
   * progreso: el reseteo es síncrono y tarda segundos.
   */
  const resetPasswordMutation = useMutation({
    mutationFn: () => vmsApi.resetPassword(vmId, vm!.name),
    onSuccess: (r) => {
      setResetOpen(false)
      provisioning.attach({
        vmId,
        vmName: vm!.name,
        osFamily: vm!.template?.os_family || vm!.os_family,
        password: r.password,
        username: r.username,
        tienePublica: Boolean(vm!.network.ip_address),
        host: vm!.network.effective_ip,
        // El puerto PUBLICADO, no `remote_port` (que es el 22/3389 interno): el
        // cartel arma con esto el comando de acceso, y con el interno sobre una
        // IP pública ese comando no conecta.
        port: r.access_port,
        notes: r.notes ?? undefined
      })
      setToast(t('vms.toast.passwordReset'))
    },
    onError
  })
  const transferMutation = useMutation({
    mutationFn: (toUserId: number) => vmsApi.transfer(vmId, toUserId),
    onSuccess: () => { setTransferOpen(false); invalidate(); setToast(t('vms.toast.transferred')) },
    onError
  })
  const egressMutation = useMutation({
    mutationFn: (enabled: boolean) => vmsApi.setEgress(vmId, enabled),
    onSuccess: () => { invalidate(); setToast(t('vms.toast.egressUpdated')) },
    onError
  })
  const detectOsMutation = useMutation({
    mutationFn: () => vmsApi.detectOs(vmId),
    onSuccess: (r) => {
      invalidate()
      qc.invalidateQueries({ queryKey: [...qk.vm(vmId), 'connection'] })
      setToast(r.family === 'unknown'
        ? t('vms.toast.osDetectFailed')
        : t('vms.toast.osDetected', { name: r.name || r.family }))
    },
    onError
  })
  const reapplyNetMutation = useMutation({
    mutationFn: () => vmsApi.reapplyNetwork(vmId),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: [...qk.vm(vmId), 'netinfo'] })
      setToast(r.status === 'reparada'
        ? t('vms.toast.netRepaired')
        : t('vms.toast.netAlreadyOk'))
    },
    onError
  })
  const reassignIpMutation = useMutation({
    mutationFn: (ipPoolId: number) => vmsApi.reassignIp(vmId, ipPoolId),
    onSuccess: (r) => { setIpOpen(false); invalidate(); setToast(r.warning || t('vms.toast.ipReassigned')) },
    onError
  })

  const [suspendOpen, setSuspendOpen] = useState(false)
  const [suspendReason, setSuspendReason] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [reinstallOpen, setReinstallOpen] = useState(false)
  const [prepareOpen, setPrepareOpen] = useState(false)
  const [publishOpen, setPublishOpen] = useState(false)
  const [isoOpen, setIsoOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [transferTo, setTransferTo] = useState('')
  const [editOpen, setEditOpen] = useState(false)
  const [ipOpen, setIpOpen] = useState(false)
  const [newIpId, setNewIpId] = useState('')
  const [newPort, setNewPort] = useState({ private_port: '', public_port: '', protocol: 'tcp', label: '' })

  const usersQuery = useQuery({ queryKey: qk.users, queryFn: () => usersApi.list({ limit: MAX_PAGE_LIMIT }), enabled: transferOpen })
  const freeIpsQuery = useQuery({ queryKey: qk.ipPool('free'), queryFn: () => ipPoolApi.list('free'), enabled: ipOpen })

  const openPort = useMutation({
    mutationFn: () => vmsApi.openPort(vmId, {
      private_port: Number(newPort.private_port),
      public_port: newPort.public_port ? Number(newPort.public_port) : undefined,
      protocol: newPort.protocol,
      label: newPort.label || undefined
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [...qk.vm(vmId), 'ports'] })
      setNewPort({ private_port: '', public_port: '', protocol: 'tcp', label: '' })
    },
    onError
  })
  const closePort = useMutation({
    mutationFn: (portId: number) => vmsApi.closePort(vmId, portId),
    onSuccess: () => qc.invalidateQueries({ queryKey: [...qk.vm(vmId), 'ports'] }),
    onError
  })

  // Arriba de los `return` de carga a propósito: es un hook, y llamarlo después
  // de un return condicional lo saltearía en el primer render y React tiraría
  // "rendered fewer hooks than expected".
  const { esLaboratorio, publishAddress, publicHostname } = useOperationMode()

  if (vmQuery.isLoading) return <CircularProgress />
  if (vmQuery.isError || !vmQuery.data) return <Alert severity="error">{t('vms.detail.loadError')}</Alert>

  const vm = vmQuery.data
  const conn = connQuery.data
  const running = (vm.live_state || vm.last_known_state) === 'running'

  const puedeVerVpc = hasPermission('vpc.read.own') || hasPermission('vpc.read.all')
  const redesDeLaVm = vpcQuery.data || []
  const canPower = hasPermission('vms.power.own') || hasPermission('vms.power.all')
  const canDelete = hasPermission('vms.delete.own') || hasPermission('vms.delete.all')
  const canReinstall = hasPermission('vms.reinstall.own') || hasPermission('vms.reinstall.all')
  /*
    Armar plantillas. Se muestra con `templates.write` -- que un Administrador ya
    tiene-- y sobre VMs que el panel gestiona: publicar el disco de una maquina
    adoptada del host, cuyo XML escribio otro, no tiene forma de salir bien.

    Que el DUEÑO tenga que ser administrador lo decide el servidor y no esta
    pantalla: el motivo -- que los archivos del cliente serian la base de todas
    las VMs futuras-- es una regla del producto, no una condicion de la vista, y
    el preflight lo explica con todas las letras.
  */
  const puedeArmarPlantilla = hasPermission('templates.write') && Boolean(vm?.xml_gestionado_por_panel)
  // Sin plantilla de origen: se creó vacía. Y si además no se le detectó nada,
  // no hay sistema operativo adentro — varias acciones de la ficha dejan de
  // tener sentido, no solo de nombre.
  const esVacia = !vm.template
  const sinSistema = esVacia && vm.os_family === 'unknown'

  const canResetPassword = hasPermission('vms.password.reset.own') || hasPermission('vms.password.reset.all')
  const familia = vm.template?.os_family || vm.os_family
  const agenteAusente = vm.guest_agent === 'ausente'

  /**
   * Por qué NO se puede restablecer la contraseña, o `null` si se puede.
   *
   * Son tres motivos distintos y cada uno se arregla de una forma, así que se
   * distinguen en vez de deshabilitar el botón sin decir nada:
   *
   *  - `sinSistema`: no hay ningún sistema operativo instalado, así que no hay
   *    cuenta que cambiar. Acá el botón directamente NO SE MUESTRA: deshabilitado
   *    seguiría sugiriendo que existe una contraseña.
   *  - Windows apagada: en Windows sólo hay camino online (guest agent), y el
   *    agente necesita la VM encendida.
   *  - Agente ausente con la VM encendida: el camino online no tiene por dónde
   *    entrar. En Linux hay salida —apagarla y usar el camino offline, que
   *    escribe el /etc/shadow con libguestfs—, y el tooltip lo dice.
   */
  const motivoSinReseteo = (() => {
    if (!vm.managed) return 'vms.resetPassword.needsManaged'
    if (running && agenteAusente) {
      return familia === 'windows' ? 'vms.resetPassword.needsAgent' : 'vms.resetPassword.needsAgentOrOff'
    }
    if (!running && familia === 'windows') return 'vms.resetPassword.needsRunning'
    return null
  })()
  const puedeResetear = canResetPassword && !motivoSinReseteo
  const canUpdate = hasPermission('vms.update.own') || hasPermission('vms.update.all')
  const canPorts = hasPermission('network.ports.manage.own') || hasPermission('network.ports.manage.all')
  const canEgress = hasPermission('network.egress.toggle.own') || hasPermission('network.egress.toggle.all')
  const canSuspend = hasPermission('vms.suspend')
  const canTransfer = hasPermission('vms.transfer')
  const canEditIp = hasPermission('ippool.write')
  const canMedia = hasPermission('vms.media.manage.own') || hasPermission('vms.media.manage.all')
  // El XML tiene que ser del panel: en una VM adoptada del host, regenerarlo le
  // borraría lo que se configuró a mano. `managed` no sirve para distinguirlas.
  const puedeCambiarMedio = canMedia && vm.xml_gestionado_por_panel && !vm.admin_suspended
  const dedicated = vm.network.mode === 'dedicated_ip'
  /**
   * Publicar un puerto es, y es solo, exponerlo a internet: por eso la solapa
   * existe únicamente cuando hay IP pública.
   *
   * Antes aparecía siempre, y en una VM sin pública abría una lista que no
   * publicaba nada — era una regla de firewall hacia la red interna, con el
   * mismo nombre y la misma pantalla que la función que sí publica. Hoy la red
   * interna va abierta desde los orígenes de confianza de la VM, así que no hay
   * ninguna lista que mantener de ese lado.
   */
  const tienePublica = Boolean(vm.network.ip_address)

  /**
   * En un panel sobre red privada la solapa existe SIEMPRE, y no porque se haya
   * relajado la regla: la regla es la misma —se publica lo que sale fuera de la
   * red de confianza de la máquina— y lo que cambió es dónde sale. Ahí no hay
   * ninguna IP pública, así que atarla a `tienePublica` la escondería en el
   * único modo donde publicar un puerto es la forma normal de llegar.
   *
   * En laboratorio hay hasta DOS direcciones y son dos cosas distintas:
   *
   *   `direccionEnLaRed`  donde atiende de verdad. La propia de la VM si tiene
   *                       una del pool, y si no la del servidor, compartida.
   *   `direccionPublicada` lo que se anuncia: el nombre público si hay uno, que
   *                       es lo único que le sirve a alguien fuera de la casa.
   *
   * Se muestran las dos etiquetadas cuando son distintas, y una sola sin
   * etiquetas cuando no. Hacen falta las dos porque el router típico no hace NAT
   * loopback: desde la casa el nombre puede no resolver hacia adentro, y desde
   * afuera la de la LAN no funciona nunca. Mostrar una sola obliga a la mitad de
   * la gente a adivinar cuál es la suya.
   */
  const direccionEnLaRed = esLaboratorio
    ? (vm.network.ip_address || publishAddress)
    : vm.network.ip_address
  const direccionPublicada = (esLaboratorio && publicHostname) || direccionEnLaRed
  // La segunda línea solo cuando aporta algo: sin nombre público las dos serían
  // la misma cadena, y repetirla se lee como si fueran dos caminos distintos.
  const direccionAlternativa = direccionPublicada === direccionEnLaRed ? null : direccionEnLaRed
  const puedePublicar = esLaboratorio ? Boolean(direccionEnLaRed) : tienePublica
  // Si le quitan la IP pública mientras se mira la solapa de Puertos, esa solapa
  // deja de existir: sin esto la pantalla quedaría en blanco.
  const solapa = tab === 'ports' && !puedePublicar ? 'overview' : tab

  function copy (v: string) { navigator.clipboard.writeText(v).then(() => setToast(t('common.actions.copied'))).catch(() => {}) }

  return (
    <Box>
      <Stack direction="row" alignItems="center" spacing={1.5} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
        <Typography variant="h5">{vm.name}</Typography>
        <Chip size="small" variant="outlined" label={vm.live_state || vm.last_known_state}
          color={running ? 'success' : 'default'} />
        <Chip size="small" variant="outlined"
          label={vm.os_name || OS_LABEL[vm.os_family] || vm.os_family}
          color={vm.os_family === 'unknown' ? 'warning' : 'default'} />
        {vm.admin_suspended && (
          <Tooltip title={vm.suspend_reason || t('vms.detail.suspendedByAdmin')}>
            <Chip size="small" color="error" label={t('vms.detail.suspendedChip')} />
          </Tooltip>
        )}
        {/* El chip está desde el día uno, mucho antes de que haya fecha: lo que
            informa es que ESTA máquina tiene una condición distinta, no que esté
            por vencerse. La urgencia la comunica la alerta de abajo. */}
        {vm.created_by_trial && (
          <Tooltip title={t('vms.detail.trialChipHelp')}>
            <Chip size="small" variant="outlined" color="info" label={t('vms.detail.trialChip')} />
          </Tooltip>
        )}
        {/* Con un ISO montado la máquina arranca del CD y no de su disco, que
            explica solo el «instalé algo y sigue apareciendo el instalador».
            Por eso va acá arriba y no escondido en una solapa. */}
        {vm.mounted_iso && (
          <Tooltip title={t('vms.detail.isoMountedHelp', { name: vm.mounted_iso })}>
            <Chip size="small" variant="outlined" color="warning" icon={<AlbumIcon />}
              label={t('vms.detail.isoMounted')} />
          </Tooltip>
        )}
      </Stack>

      {/* Credenciales del alta: arriba de todo y una sola vez. */}
      {freshCreds && <CredentialsBanner creds={freshCreds} credentials={vm.credentials} />}

      {/* El equivalente para una VM vacía: en vez de una contraseña que anotar,
          lo que hay que HACER. Ocupa el mismo lugar y el mismo amarillo porque
          cumple la misma función —decir qué sigue apenas se crea la máquina—
          pero no es de una sola vez: es una lista de pendientes que sigue
          valiendo hasta que haya un sistema instalado, y se va sola cuando
          «Detectar» encuentra uno. */}
      {sinSistema && (
        <Alert severity="warning" icon={<AlbumIcon />} sx={{ mb: 3 }}>
          <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 0.5 }}>
            {t('vms.blank.title')}
          </Typography>
          <Typography variant="body2" sx={{ mb: 1 }}>{t('vms.blank.intro')}</Typography>
          <Box component="ol" sx={{ m: 0, pl: 2.5, '& li': { mb: 0.5 } }}>
            <li>{t('vms.blank.step1')}</li>
            <li>{t('vms.blank.step2')}</li>
            <li>{t('vms.blank.step3')}</li>
            <li>{t('vms.blank.step4')}</li>
          </Box>
        </Alert>
      )}

      {vm.admin_suspended && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {t('vms.detail.adminSuspendedAlert')}
          {vm.suspend_reason ? t('vms.detail.adminSuspendedReason', { reason: vm.suspend_reason }) : ''}
        </Alert>
      )}
      {/* Va DEBAJO de la de suspensión y no arriba: primero por qué se apagó,
          después qué pasa si no hace nada. Al revés, la fecha de borrado llega
          antes de que se entienda de dónde salió.

          `warning` y no `error` a propósito: todavía se puede evitar, y el rojo
          está tomado por la suspensión, que ya ocurrió. */}
      {vm.trial_delete_after && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {t('vms.detail.trialDeleteAlert', { date: fechaDeBorrado(vm.trial_delete_after) })}
        </Alert>
      )}
      {actionError && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setActionError(null)}>{actionError}</Alert>}

      {/* Barra de acciones: todo lo que se puede hacer sobre la VM, siempre
          visible. Botones PLANOS (`variant="text"`) y del mismo peso, como la
          barra de acciones de la consola de Google Cloud: con `contained` y
          `outlined` mezclados, el relleno y el color competían entre sí y la
          jerarquía visual terminaba diciendo que "Forzar apagado" era tan
          importante como "Iniciar". El color queda para lo destructivo, que es
          donde de verdad hace falta frenar al ojo. */}
      <Card variant="outlined" sx={{ mb: 2 }}>
        {/* El `&:last-child` es necesario: MUI le mete a `CardContent` una regla
            propia `&:last-child { padding-bottom: 24px }` pensada para tarjetas
            de contenido, y esa regla le gana en especificidad al `py` del `sx`.
            Sin anularla, la barra queda con el doble de aire abajo que arriba. */}
        <CardContent sx={{ py: 1, '&:last-child': { pb: 1 } }}>
          <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap alignItems="center">
            <Button variant="text" color="inherit" startIcon={<PlayIcon />}
              disabled={!canPower || running || vm.admin_suspended || powerAction.isPending}
              onClick={() => powerAction.mutate('start')}>{t('vms.actions.start')}</Button>
            {/* Sin sistema operativo, apagar y reiniciar son FORZADOS —lo decide
                el servidor— porque el apagado ordenado lo atiende el sistema y
                acá no hay ninguno: un ACPI se quedaría esperando el timeout
                completo para no apagar nada. El tooltip lo dice; el botón no
                cambia de nombre porque hace lo mismo que promete. */}
            <Tooltip title={sinSistema ? t('vms.actions.stopForcedHint') : ''}>
              <span>
                <Button variant="text" color="inherit" startIcon={<StopIcon />}
                  disabled={!canPower || !running || powerAction.isPending}
                  onClick={() => powerAction.mutate('shutdown')}>{t('vms.actions.stop')}</Button>
              </span>
            </Tooltip>
            <Tooltip title={sinSistema ? t('vms.actions.rebootForcedHint') : ''}>
              <span>
                <Button variant="text" color="inherit" startIcon={<RestartIcon />}
                  disabled={!canPower || !running || powerAction.isPending}
                  onClick={() => powerAction.mutate('reboot')}>{t('vms.actions.reboot')}</Button>
              </span>
            </Tooltip>
            {/* Redundante en una VM vacía: «Apagar» ya es forzado. Dos botones
                que hacen exactamente lo mismo sólo invitan a preguntarse cuál
                es el bueno. Vuelve solo en cuanto se detecte un sistema. */}
            {!sinSistema && (
              <Button variant="text" color="inherit" startIcon={<PowerIcon />}
                disabled={!canPower || !running || powerAction.isPending}
                onClick={() => powerAction.mutate('poweroff')}>{t('vms.actions.forceStop')}</Button>
            )}

            <Button variant="text" color="inherit" startIcon={<TerminalIcon />}
              disabled={!running} onClick={() => openConsoleWindow(vm.id, 'console')}>{t('vms.actions.console')}</Button>

            {canSuspend && (vm.admin_suspended
              ? <Button variant="text" color="success"
                  disabled={resumeMutation.isPending} onClick={() => resumeMutation.mutate()}>{t('vms.actions.resume')}</Button>
              : <Button variant="text" color="inherit" startIcon={<PauseIcon />}
                  onClick={() => setSuspendOpen(true)}>{t('vms.actions.suspend')}</Button>
            )}
            {canUpdate && (
              <Button variant="text" color="inherit" startIcon={<TuneIcon />}
                onClick={() => setEditOpen(true)}>
                {t('common.actions.edit')}
              </Button>
            )}
            {canTransfer && (
              <Button variant="text" color="inherit" startIcon={<SwapIcon />}
                onClick={() => setTransferOpen(true)}>{t('vms.actions.transfer')}</Button>
            )}
            {/* Detectar qué sistema tiene. Es un botón con TEXTO y no solo la
                lupa que había en la tarjeta Sistema: en una VM recién instalada
                a mano es la acción principal —de ella dependen el puerto de
                acceso, la consola y el reseteo de contraseña— y estaba escondida
                detrás de un ícono sin etiqueta. */}
            {canUpdate && (
              <Tooltip title={t('vms.detail.redetect')}>
                <span>
                  <Button variant="text" color={sinSistema ? 'primary' : 'inherit'} startIcon={<SearchIcon />}
                    disabled={detectOsMutation.isPending}
                    onClick={() => detectOsMutation.mutate()}>
                    {t('vms.actions.detectOs')}
                  </Button>
                </span>
              </Tooltip>
            )}
            {/* Sin sistema operativo NO se muestra: no hay ninguna cuenta cuya
                contraseña cambiar, y un botón deshabilitado seguiría sugiriendo
                que existe una. Cuando sí hay sistema pero la acción no va a
                funcionar, se deshabilita diciendo por qué. */}
            {canResetPassword && vm.managed && !sinSistema && (
              <Tooltip title={motivoSinReseteo ? t(motivoSinReseteo) : ''}>
                <span>
                  <Button variant="text" color="inherit" startIcon={<KeyIcon />}
                    disabled={!puedeResetear || resetPasswordMutation.isPending}
                    onClick={() => setResetOpen(true)}>{t('vms.actions.resetPassword')}</Button>
                </span>
              </Tooltip>
            )}
            {/* Un solo botón que alterna: si no hay nada montado ofrece montar,
                y si hay algo ofrece expulsarlo. Dos botones fijos obligarían a
                deshabilitar uno de los dos siempre, que dice lo mismo con más
                ruido. */}
            {puedeCambiarMedio && (
              <Button variant="text" color="inherit" startIcon={<AlbumIcon />}
                onClick={() => setIsoOpen(true)}>
                {vm.mounted_iso ? t('vms.actions.ejectIso') : t('vms.actions.mountIso')}
              </Button>
            )}
            {canReinstall && vm.managed && (
              <Button variant="text" color="warning" startIcon={<ReinstallIcon />}
                disabled={vm.admin_suspended || reinstallMutation.isPending}
                onClick={() => setReinstallOpen(true)}>
                {esVacia ? t('vms.actions.format') : t('vms.actions.reinstall')}
              </Button>
            )}
            {puedeArmarPlantilla && (
              <>
                {/* Se grisa y se explica en vez de esconderse: es el criterio del
                    resto del panel. Esconder un boton deja al operador buscando
                    una funcion que sabe que existe. */}
                <Tooltip title={vm.admin_suspended ? t('vms.detail.suspendedByAdmin') : t('templates.prepare.hint')}>
                  <span>
                    <Button variant="text" color="inherit" startIcon={<BuildIcon />}
                      disabled={vm.admin_suspended}
                      onClick={() => setPrepareOpen(true)}>
                      {t('templates.prepare.action')}
                    </Button>
                  </span>
                </Tooltip>
                <Tooltip title={vm.last_known_state === 'running' ? t('templates.publish.needsOff') : t('templates.publish.hint')}>
                  <span>
                    <Button variant="text" color="inherit" startIcon={<LayersIcon />}
                      disabled={vm.last_known_state === 'running' || vm.admin_suspended}
                      onClick={() => setPublishOpen(true)}>
                      {t('templates.publish.action')}
                    </Button>
                  </span>
                </Tooltip>
              </>
            )}
            {canDelete && (
              <Button variant="text" color="error" startIcon={<DeleteIcon />}
                onClick={() => setDeleteOpen(true)}>{t('common.actions.delete')}</Button>
            )}
          </Stack>
        </CardContent>
      </Card>

      <Tabs value={solapa} onChange={(_e, v) => setTab(v)} variant="scrollable" scrollButtons="auto"
        sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Tab value="overview" label={t('vms.detail.tabs.overview')} />
        <Tab value="access" label={t('vms.detail.tabs.access')} />
        <Tab value="network" label={t('vms.detail.tabs.network')} />
        {puedePublicar && <Tab value="ports" label={t('vms.detail.tabs.ports')} />}
      </Tabs>

      {solapa === 'overview' && (
        <Grid container spacing={2}>
          {/* Consumo real, no lo asignado: las tarjetas de abajo ya dicen cuánto
              tiene la VM, y repetirlo acá con una barra al 100% no informaría
              nada. Lo que falta saber es cuánto de eso está usando. */}
          <Grid size={{ xs: 12, md: 4 }}>
            <ConsumoTile
              icon={<CpuIcon />}
              label={t('vms.detail.vcpus')}
              detail={usageQuery.data?.cpu
                ? `${usageQuery.data.cpu.used_vcpus} / ${usageQuery.data.cpu.total_vcpus}`
                : `${vm.vcpus} asignadas`}
              percent={usageQuery.data?.cpu?.percent ?? null}
            />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <ConsumoTile
              icon={<RamIcon />}
              label={t('vms.detail.memory')}
              detail={usageQuery.data?.memory
                ? `${usageQuery.data.memory.used_mb} / ${usageQuery.data.memory.total_mb} MB`
                : `${vm.memory_mb} MB asignados`}
              percent={usageQuery.data?.memory?.percent ?? null}
            />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <ConsumoTile
              icon={<DiskIcon />}
              label={t('vms.detail.disk')}
              detail={usageQuery.data?.disk
                ? `${usageQuery.data.disk.used_gb} / ${usageQuery.data.disk.total_gb} GB`
                : `${vm.disk_gb} GB asignados`}
              percent={usageQuery.data?.disk?.percent ?? null}
            />
          </Grid>

          {/* El disco que ve el huésped puede ser MENOR que el que se le vendió
              si no extendió la partición al arrancar. Sin este aviso el usuario
              ve "288 GB" donde pagó 300 y parece un error de facturación. */}
          {usageQuery.data?.disk && usageQuery.data.disk.total_gb < usageQuery.data.disk.allocated_gb * 0.95 && (
            <Grid size={12}>
              <Alert severity="warning">
                <Trans k="vms.detail.diskNotGrown" c={{ b: <b /> }}
                  v={{ allocated: usageQuery.data.disk.allocated_gb, total: usageQuery.data.disk.total_gb }} />
              </Alert>
            </Grid>
          )}

          <Grid size={{ xs: 12, md: 6 }}>
            <Card variant="outlined">
              <CardContent>
                <Typography variant="subtitle2" gutterBottom>{t('vms.detail.resources')}</Typography>
                <Table size="small">
                  <TableBody>
                    <TableRow><TableCell>vCPUs</TableCell><TableCell>{vm.vcpus}</TableCell></TableRow>
                    <TableRow><TableCell>{t('vms.detail.memory')}</TableCell><TableCell>{vm.memory_mb} MB</TableCell></TableRow>
                    <TableRow><TableCell>{t('vms.detail.disk')}</TableCell><TableCell>{vm.disk_gb} GB</TableCell></TableRow>
                    <TableRow><TableCell>{t('vms.detail.template')}</TableCell><TableCell>{vm.template?.name || '—'}</TableCell></TableRow>
                    <TableRow><TableCell>{t('vms.detail.owner')}</TableCell><TableCell>{vm.owner.email}</TableCell></TableRow>
                    <TableRow>
                      <TableCell>{t('vms.detail.plan')}</TableCell>
                      <TableCell>{vm.plan?.name || 'A medida'}</TableCell>
                    </TableRow>
                    {/* La red es lo primero que hay que poder mirar de un
                        vistazo: define si la VM es alcanzable desde internet y
                        es la única elección del alta que se cobra aparte. Sin
                        esta fila había que ir a la pestaña Red para saberlo. */}
                    <TableRow>
                      <TableCell>{t('vms.wizard.network')}</TableCell>
                      <TableCell>
                        {/* Tres estados, no dos. Con el binario viejo una VM NAT
                            CON publica se anunciaba como "sin exposición a
                            internet" estando publicada: la peor forma de
                            equivocarse en esta fila. */}
                        <Chip size="small" variant="outlined"
                          color={tienePublica ? 'primary' : 'default'}
                          label={dedicated
                            ? t('vms.detail.modeDedicated')
                            : tienePublica ? t('vms.detail.ipPublicNat') : t('vms.wizard.privateIp')} />
                        <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
                          {tienePublica
                            ? <>{vm.network.ip_address} · {t('vms.detail.reachable')}</>
                            : <>{vm.network.private_ip} · {t('vms.detail.notExposed')}</>}
                        </Typography>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>{t('vms.detail.cost')}</TableCell>
                      <TableCell>
                        {vm.billing_exempt
                          ? <Chip size="small" variant="outlined" color="success" label={t('vms.list.noCharge')} />
                          : <>
                              {t('vms.detail.priceIn', { price: precio(vm.hourly_rate), unit: etiqueta })}
                              {/* La equivalencia en otra cadencia, y el aviso de
                                  que esta tarifa se congeló al crear la VM: no
                                  tiene por qué coincidir con el precio actual
                                  del plan, y sin decirlo parece un error. */}
                              <Typography variant="caption" color="text.secondary" display="block">
                                {t('vms.detail.rateFixed', { equivalence: equivalencia(vm.hourly_rate) })}
                              </Typography>
                              {tienePublica && (
                                <Typography variant="caption" color="text.secondary" display="block">
                                  {t('vms.detail.includesPublicIp')}
                                </Typography>
                              )}
                            </>}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <Card variant="outlined">
              <CardContent>
                <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
                  <Typography variant="subtitle2">{t('vms.detail.system')}</Typography>
                  <Tooltip title={t('vms.detail.redetect')}>
                    <span>
                      <IconButton size="small" disabled={detectOsMutation.isPending}
                        onClick={() => detectOsMutation.mutate()}><SearchIcon fontSize="small" /></IconButton>
                    </span>
                  </Tooltip>
                </Stack>
                <Table size="small">
                  <TableBody>
                    <TableRow><TableCell>{t('vms.detail.os')}</TableCell><TableCell>{vm.os_name || OS_LABEL[vm.os_family]}</TableCell></TableRow>
                    {/* `remote_port` es el puerto DENTRO del huesped (3389 fijo en
                        Windows, 22 en Linux), no por donde se conecta uno: el
                        publicado es el ofuscado de `vm_port_forwards`. Esta fila
                        decia "Acceso remoto: puerto 3389" y mandaba a la gente a
                        probar el 3389 contra la IP publica, que esta cerrado. El
                        dato de conexion de verdad esta en la pestaña Acceso, que
                        lo pide a /connection. */}
                    <TableRow>
                      <TableCell>{t('vms.detail.guestPort')}</TableCell>
                      <TableCell>
                        {vm.remote_port
                          ? t('vms.detail.guestPortValue', { port: vm.remote_port, proto: vm.os_family === 'windows' ? 'RDP' : 'SSH' })
                          : '—'}
                      </TableCell>
                    </TableRow>
                    <TableRow><TableCell>{t('vms.detail.status')}</TableCell><TableCell>{vm.live_state || vm.last_known_state}</TableCell></TableRow>
                    <TableRow><TableCell>MAC</TableCell><TableCell><code>{vm.mac_address || '—'}</code></TableCell></TableRow>
                    <TableRow><TableCell>{t('vms.detail.uuid')}</TableCell><TableCell><code style={{ fontSize: 11 }}>{vm.libvirt_uuid}</code></TableCell></TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
      )}

      {solapa === 'access' && (
        <Card variant="outlined">
          <CardContent>
            {/* Solo para las VMs que TIENEN un sistema sin identificar todavía
                —las adoptadas del host—, donde el problema es que no se sabe cuál
                de las dos vías sirve. Las vacías ya tienen arriba el cartel con
                la lista completa de lo que falta, y repetirlo acá sería decir lo
                mismo dos veces con menos contexto. */}
            {vm.os_family === 'unknown' && !sinSistema && (
              <Alert severity="warning" sx={{ mb: 2 }}
                action={<Button size="small" onClick={() => detectOsMutation.mutate()}>{t('vms.detail.detect')}</Button>}>
                {t('vms.detail.osUnknownAlert')}
              </Alert>
            )}

            {/* De dónde salió el dato. Leer el disco dice qué hay INSTALADO, que
                no siempre es lo que arrancó, así que se aclara en vez de
                afirmar de más. */}
            {conn?.os_detected_source === 'disk' && (
              <Alert severity="info" sx={{ mb: 2 }}>
                {t('vms.detail.osFromDisk', { name: conn.os_name || conn.os_family })}
              </Alert>
            )}

            {/* Sin el agente no hay reconfiguración de red ni reseteo de
                contraseña en caliente. Se dice acá, con el comando exacto para
                el sistema detectado, en vez de dejar que el usuario descubra
                solo por qué esos botones no le funcionan. */}
            {conn?.agente === 'ausente' && (
              <Alert severity="warning" sx={{ mb: 2 }}>
                {t('vms.detail.agentMissing')}
                <Box component="pre" sx={{ m: 0, mt: 1, p: 1, borderRadius: 1, bgcolor: 'action.hover', fontSize: 12, overflowX: 'auto' }}>
                  {comandoDelAgente(conn.os_family, conn.os_variant)}
                </Box>
              </Alert>
            )}
            <Stack spacing={2}>
              {(conn?.methods || []).map((m) => (
                <Card key={m.type} variant="outlined" sx={{ bgcolor: m.recommended ? 'action.hover' : undefined }}>
                  <CardContent>
                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} justifyContent="space-between" alignItems={{ sm: 'center' }}>
                      <Box>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Typography variant="subtitle1" fontWeight={600}>{m.label}</Typography>
                          {m.recommended && <Chip size="small" color="primary" label={t('vms.detail.recommended')} />}
                        </Stack>
                        {m.host && (
                          <Typography variant="body2" color="text.secondary">
                            {m.type === 'serial'
                              ? <code>ssh {m.username}@{m.host} -p {m.port}</code>
                              : <code>{m.host}:{m.port}</code>}
                            <IconButton size="small" onClick={() => copy(m.type === 'serial' ? `ssh ${m.username}@${m.host} -p ${m.port}` : `${m.host}:${m.port}`)}>
                              <ContentCopyIcon sx={{ fontSize: 13 }} />
                            </IconButton>
                          </Typography>
                        )}
                        {/* El segundo comando, para quien está en la MISMA red
                            que el servidor. Sólo aparece cuando el de arriba es
                            un nombre público: desde la casa ese nombre suele no
                            resolver hacia adentro —el router típico no hace NAT
                            loopback— y quien esté ahí necesita éste. */}
                        {m.host && m.lan_host && (
                          <Typography variant="body2" color="text.secondary">
                            {t('vms.detail.fromLanPrefix')}{' '}
                            {m.type === 'serial'
                              ? <code>ssh {m.username}@{m.lan_host} -p {m.port}</code>
                              : <code>{m.lan_host}:{m.port}</code>}
                            <IconButton size="small" onClick={() => copy(m.type === 'serial' ? `ssh ${m.username}@${m.lan_host} -p ${m.port}` : `${m.lan_host}:${m.port}`)}>
                              <ContentCopyIcon sx={{ fontSize: 13 }} />
                            </IconButton>
                          </Typography>
                        )}
                        {m.type === 'console' && (
                          <Typography variant="body2" color="text.secondary">
                            {t('vms.detail.consoleOutOfBand')}
                          </Typography>
                        )}
                        {/* Lo manda el backend cuando no hay destino externo que
                            mostrar, que es el caso de las VMs en NAT: sin esto,
                            la tarjeta quedaba sin explicar por qué no hay un
                            comando para copiar. */}
                        {m.note && (
                          <Typography variant="body2" color="text.secondary">{m.note}</Typography>
                        )}
                      </Box>
                      <Stack direction="row" spacing={1}>
                        {m.in_browser && (
                          <Button variant="contained" size="small" disabled={!m.available}
                            onClick={() => openConsoleWindow(vm.id, m.type as 'console' | 'serial')}>
                            {t('vms.ports.open')}
                          </Button>
                        )}
                        {m.type === 'rdp' && (
                          <>
                            <Button variant="outlined" size="small" disabled={!m.available}
                              onClick={() => openConsoleWindow(vm.id, 'rdp')}>{t('vms.detail.viewData')}</Button>
                            <Button variant="contained" size="small" disabled={!m.available}
                              onClick={() => vmsApi.downloadRdp(vm.id, vm.name).catch(onError)}>
                              {t('common.actions.download', { what: '.rdp' })}
                            </Button>
                          </>
                        )}
                      </Stack>
                    </Stack>
                  </CardContent>
                </Card>
              ))}
            </Stack>
          </CardContent>
        </Card>
      )}

      {solapa === 'network' && (
        <Stack spacing={2}>
          {/* A qué otras máquinas llega esta. Va PRIMERO en la solapa de red
              porque es la pregunta que trae a alguien acá: dos servidores
              propios que no se pinguean. El default —no ve a ninguna— no
              produce ningún error en ninguna parte, así que si esta tarjeta no
              lo dijera, no lo diría nada. */}
          {puedeVerVpc && vm.network.private_ip && (
            <Card variant="outlined">
              <CardContent>
                <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }} flexWrap="wrap" useFlexGap>
                  <Typography variant="subtitle2">{t('vpc.onVm.title')}</Typography>
                  <Button size="small" onClick={() => navigate('/redes-internas')}>{t('vpc.onVm.manage')}</Button>
                </Stack>
                {redesDeLaVm.length === 0
                  ? <Typography variant="body2" color="text.secondary">{t('vpc.onVm.none')}</Typography>
                  : (
                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                      {redesDeLaVm.map((r) => (
                        <Chip
                          key={r.id}
                          size="small"
                          label={r.name}
                          variant={r.enabled ? 'filled' : 'outlined'}
                          onClick={() => navigate(`/redes-internas/${r.id}`)}
                        />
                      ))}
                    </Stack>
                    )}
              </CardContent>
            </Card>
          )}

          <Card variant="outlined">
            <CardContent>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }} justifyContent="space-between">
                <Box>
                  <Typography variant="subtitle2">{t('vms.detail.internetEgress')}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {tienePublica
                      ? t('vms.detail.egressHelpPublic')
                      : t('vms.detail.egressHelpPrivate')}
                  </Typography>
                </Box>
                <FormControlLabel
                  control={
                    <Switch checked={vm.internet_egress} disabled={!canEgress || egressMutation.isPending}
                      onChange={(e) => egressMutation.mutate(e.target.checked)} />
                  }
                  label={vm.internet_egress ? t('vms.detail.egressOn') : t('vms.detail.egressOff')}
                />
              </Stack>
            </CardContent>
          </Card>

          <Card variant="outlined">
            <CardContent>
              <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
                <Typography variant="subtitle2">{t('vms.detail.adapters')}</Typography>
                <Stack direction="row" spacing={1} alignItems="center">
                  {netQuery.data && (
                    <Chip size="small" variant="outlined"
                      label={netQuery.data.source === 'guest-agent' ? t('vms.detail.readFromVm') : t('vms.detail.perPanel')} />
                  )}
                  {/* Reconfigura la red por el guest agent, que funciona aunque
                      la VM no tenga red — que es justamente el caso a reparar.

                      Sirve para los dos sistemas, por motivos distintos: en
                      Windows porque cloudbase-init a veces no aplica la red en
                      el primer arranque y queda una APIPA 169.254.x.x; en Linux
                      porque cloud-init solo la escribe en el primer arranque, y
                      una VM creada vacía nunca tuvo cloud-init.

                      Con el SO sin detectar no se ofrece: el script que se manda
                      es distinto en cada uno y el backend lo rechaza. */}
                  {(vm.os_family === 'windows' || vm.os_family === 'linux') && canUpdate && (
                    // Mismo criterio que el reseteo de contraseña: reparar la red
                    // entra por el guest agent y por ningún otro lado, así que sin
                    // agente el botón dice por qué en vez de fallar al apretarlo.
                    <Tooltip title={agenteAusente ? t('vms.detail.repairNeedsAgent') : t('vms.detail.reapplyNetwork')}>
                      <span>
                        <Button size="small" variant="outlined"
                          disabled={reapplyNetMutation.isPending || agenteAusente}
                          onClick={() => reapplyNetMutation.mutate()}>
                          {reapplyNetMutation.isPending ? t('common.state.applying') : t('vms.detail.repairNetwork')}
                        </Button>
                      </span>
                    </Tooltip>
                  )}
                  {canEditIp && dedicated && (
                    <Button size="small" variant="outlined" onClick={() => setIpOpen(true)}>{t('vms.detail.changeIp')}</Button>
                  )}
                </Stack>
              </Stack>

              {netQuery.isLoading && <CircularProgress size={20} />}
              {netQuery.data && netQuery.data.adapters.length === 0 && (
                <Alert severity="info">{t('vms.detail.noIpYet')}</Alert>
              )}
              {/* La VM tiene su IP y no tiene por dónde salir. Antes esto no se
                  veía: la tabla mostraba la puerta de enlace de la base, así que
                  una VM sin ruta por defecto se veía igual que una sana y el
                  síntoma aparecía recién adentro, sin internet. */}
              {netQuery.data?.gateway_aplicado === false && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                  {t('vms.detail.gatewayMissing', { gateway: netQuery.data.gateway || '—' })}
                </Alert>
              )}
              {netQuery.data && netQuery.data.adapters.length > 0 && (
                <Box sx={{ overflowX: 'auto' }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>{t('vms.detail.adapter')}</TableCell>
                        <TableCell>{t('vms.detail.ipAddress')}</TableCell>
                        <TableCell>{t('vms.detail.netmask')}</TableCell>
                        <TableCell>{t('vms.detail.gateway')}</TableCell>
                        <TableCell>MTU</TableCell>
                        <TableCell>MAC</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {netQuery.data.adapters.map((a) => (
                        <TableRow key={a.name}>
                          <TableCell>
                            <Stack direction="row" spacing={1} alignItems="center">
                              <code>{a.name}</code>
                              {a.primary && <Chip size="small" label={t('vms.detail.primary')} variant="outlined" />}
                            </Stack>
                            {a.bridge && <Typography variant="caption" color="text.secondary">bridge {a.bridge}</Typography>}
                          </TableCell>
                          <TableCell><code>{a.ip_address || '—'}</code></TableCell>
                          <TableCell><code>{a.netmask || '—'}</code>{a.prefix_len != null && <Typography variant="caption" color="text.secondary"> /{a.prefix_len}</Typography>}</TableCell>
                          <TableCell>
                            <code>{a.gateway || '—'}</code>
                            {/* Solo cuando no coinciden: lo normal es que el
                                huésped tenga puesta la que el panel le asignó, y
                                repetirla al lado no aporta nada. */}
                            {a.primary && a.gateway && a.gateway_activo !== a.gateway && (
                              <Typography variant="caption" color="warning.main" display="block">
                                {a.gateway_activo
                                  ? t('vms.detail.gatewayActual', { gateway: a.gateway_activo })
                                  : t('vms.detail.gatewayNone')}
                              </Typography>
                            )}
                          </TableCell>
                          <TableCell>{a.mtu || '—'}</TableCell>
                          <TableCell><code style={{ fontSize: 11 }}>{a.mac || '—'}</code></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Box>
              )}

              {netQuery.data && (
                <Stack direction="row" spacing={3} sx={{ mt: 2 }} flexWrap="wrap" useFlexGap>
                  <Typography variant="caption" color="text.secondary">
                    {t('vms.detail.mode')} <b>{dedicated
                      ? t('vms.detail.modeDedicated')
                      : tienePublica ? t('vms.detail.modeNat11') : t('vms.detail.modeShared')}</b>
                    {!dedicated && !tienePublica && t('vms.detail.modeSharedNote')}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">DNS: <b>{netQuery.data.dns_servers.join(', ')}</b></Typography>
                  {!netQuery.data.guest_agent && (
                    <Typography variant="caption" color="warning.main">
                      {t('vms.detail.guestAgentDown')}
                    </Typography>
                  )}
                </Stack>
              )}
            </CardContent>
          </Card>
        </Stack>
      )}

      {solapa === 'ports' && (
        <Card variant="outlined">
          <CardContent>
            <Alert severity="info" sx={{ mb: 2 }}>
              {/* El «desde dónde» sale del modo del panel: en un laboratorio
                  decir «desde internet» sería falso, y es justo la frase que
                  decide si alguien publica o no un puerto. */}
              <Trans k="vms.ports.help" c={{ b: <b /> }}
                v={{ from: esLaboratorio ? t('vms.detail.fromLanInline') : t('vms.detail.fromInternetInline') }} />
            </Alert>
            {esLaboratorio && (
              <Alert severity="info" sx={{ mb: 2 }}>
                {t('vms.ports.homelabHelp', { direccion: direccionEnLaRed || '—' })}
                {publicHostname && ` ${t('vms.ports.homelabPublicHelp', { nombre: publicHostname })}`}
              </Alert>
            )}
            {canPorts && (
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mb: 2 }} alignItems={{ sm: 'center' }}>
                <TextField size="small" label={t('vms.ports.vmPort')} type="number" required
                  value={newPort.private_port} onChange={(e) => setNewPort({ ...newPort, private_port: e.target.value })} />
                <TextField size="small" label={t('vms.ports.publicPort')} type="number" helperText={t('vms.ports.optional')}
                  value={newPort.public_port} onChange={(e) => setNewPort({ ...newPort, public_port: e.target.value })} />
                <TextField size="small" select label={t('vms.ports.protocol')} value={newPort.protocol} sx={{ minWidth: 110 }}
                  onChange={(e) => setNewPort({ ...newPort, protocol: e.target.value })}>
                  <MenuItem value="tcp">TCP</MenuItem>
                  <MenuItem value="udp">UDP</MenuItem>
                </TextField>
                <TextField size="small" label={t('vms.ports.label')} value={newPort.label}
                  onChange={(e) => setNewPort({ ...newPort, label: e.target.value })} />
                <Button variant="contained" disabled={!newPort.private_port || openPort.isPending}
                  onClick={() => openPort.mutate()}>{t('vms.ports.open')}</Button>
              </Stack>
            )}
            <Box sx={{ overflowX: 'auto' }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>{t('vms.ports.public')}</TableCell>
                    <TableCell>{t('vms.ports.inVm')}</TableCell>
                    <TableCell>{t('vms.ports.protocol')}</TableCell>
                    <TableCell>{t('vms.ports.label')}</TableCell>
                    <TableCell align="right" />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(portsQuery.data || []).map((p) => (
                    <TableRow key={p.id}>
                      <TableCell>
                        {/* Siempre el lado publico: esta solapa solo existe con IP
                            publica, y con NAT 1:1 el puerto de afuera NO es el de
                            adentro. Mostrar `private_ip:private_port` escondia el
                            puerto sorteado y hacia parecer que no se habia
                            publicado nada. */}
                        <code>{`${direccionPublicada}:${p.public_port}`}</code>
                        {direccionAlternativa && (
                          <Typography variant="caption" color="text.secondary" display="block">
                            {t('vms.ports.fromLan', { direccion: `${direccionAlternativa}:${p.public_port}` })}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>{p.private_port}</TableCell>
                      <TableCell>{p.protocol.toUpperCase()}</TableCell>
                      <TableCell>
                        {p.label || '—'}
                        {p.kind === 'system' && <Chip size="small" sx={{ ml: 1 }} label={t('vms.ports.system')} variant="outlined" />}
                      </TableCell>
                      <TableCell align="right">
                        {canPorts && (
                          <IconButton size="small" disabled={closePort.isPending} onClick={() => closePort.mutate(p.id)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {portsQuery.data?.length === 0 && (
                    <TableRow><TableCell colSpan={5}>{t('vms.ports.empty')}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </Box>
          </CardContent>
        </Card>
      )}

      {/* --- Diálogos --- */}

      <Dialog open={suspendOpen} onClose={() => setSuspendOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t('vms.suspend.title')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t('vms.suspend.help')}
          </Typography>
          <TextField autoFocus fullWidth size="small" label={t('vms.suspend.reason')}
            value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSuspendOpen(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" color="warning" disabled={suspendMutation.isPending}
            onClick={() => suspendMutation.mutate(suspendReason)}>{t('vms.actions.suspend')}</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        title={t('vms.delete.title')}
        confirmText={vm.name}
        confirmLabel={t('vms.actions.deleteConfirm')}
        loading={deleteMutation.isPending}
        error={deleteMutation.isError ? errorMessage(deleteMutation.error, t('vms.errors.deleteFailed')) : null}
        message={<>{t('vms.delete.body')} <b>{t('vms.actions.deleteWarning')}</b> {t('vms.delete.ipReturns')}</>}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setDeleteOpen(false)}
      />

      {/*
        Misma fricción que el borrado — hay que tipear el nombre — porque destruye
        lo mismo: todo el contenido del disco. Lo que NO destruye es lo que hay que
        decir con todas las letras, porque es la razón para elegir esto en vez de
        borrar y crear de nuevo.
      */}
      {/* Sin plantilla no hay nada que "reinstalar": formatear deja el disco
          vacío y listo. El texto tiene que decir eso y no prometer un sistema
          operativo ni una contraseña nueva, que es lo que decía el de siempre. */}
      <ConfirmDialog
        open={reinstallOpen}
        title={esVacia
          ? t('vms.format.title', { name: vm.name })
          : t('vms.reinstall.title', { name: vm.template?.name || vm.name })}
        confirmText={vm.name}
        confirmLabel={esVacia ? t('vms.actions.formatConfirm') : t('vms.actions.reinstallConfirm')}
        loading={reinstallMutation.isPending}
        error={reinstallMutation.isError ? errorMessage(reinstallMutation.error, t(esVacia ? 'vms.errors.formatFailed' : 'vms.errors.reinstallFailed')) : null}
        message={esVacia
          ? <>
              {t('vms.format.body', { disk: vm.disk_gb })}{' '}
              <b>{t('vms.format.warning')}</b>{' '}
              {vm.mounted_iso ? t('vms.format.keepsIso', { name: vm.mounted_iso }) : t('vms.format.noIso')}
            </>
          : <>
              {t('vms.reinstall.body', { template: vm.template?.name || '—' })}{' '}
              <b>{t('vms.reinstall.warning')}</b>{' '}
              {t('vms.reinstall.keeps')}
            </>}
        onConfirm={() => reinstallMutation.mutate()}
        onClose={() => setReinstallOpen(false)}
      />

      <PrepareTemplateDialog vm={vm} open={prepareOpen} onClose={() => setPrepareOpen(false)} />
      <PublishTemplateDialog
        vm={vm}
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        onDone={(mensaje) => setToast(mensaje)}
      />

      <ConfirmDialog
        open={resetOpen}
        title={t('vms.resetPassword.title')}
        confirmText={vm.name}
        confirmLabel={t('vms.actions.resetPasswordConfirm')}
        destructive={false}
        loading={resetPasswordMutation.isPending}
        error={resetPasswordMutation.isError ? errorMessage(resetPasswordMutation.error, t('vms.errors.resetPasswordFailed')) : null}
        message={<>
          {t('vms.resetPassword.body', { user: vm.template?.default_user || '—' })}{' '}
          {running ? t('vms.resetPassword.online') : t('vms.resetPassword.offline')}
        </>}
        onConfirm={() => resetPasswordMutation.mutate()}
        onClose={() => setResetOpen(false)}
      />

      <Dialog open={transferOpen} onClose={() => setTransferOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t('vms.transfer.title')}</DialogTitle>
        <DialogContent>
          <TextField select fullWidth size="small" sx={{ mt: 1 }} label={t('vms.transfer.newOwner')}
            value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
            {(usersQuery.data?.data || []).filter((u) => u.id !== vm.owner.id).map((u) => (
              <MenuItem key={u.id} value={String(u.id)}>{u.email}</MenuItem>
            ))}
          </TextField>
          <Typography variant="caption" color="text.secondary">
            {t('vms.transfer.help')}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTransferOpen(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={!transferTo || transferMutation.isPending}
            onClick={() => transferMutation.mutate(Number(transferTo))}>{t('vms.actions.transfer')}</Button>
        </DialogActions>
      </Dialog>

      {/* El viejo diálogo «Recursos» vivía acá y solo movía vCPU/RAM/disco.
          Ahora es un componente propio: la edición pasó a incluir el plan, la
          red y el nombre, y con la previsualización de consecuencias no entraba
          en un `maxWidth="xs"` ni en esta página, que ya es larga. */}
      <EditVmDialog
        vm={vm}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onDone={(mensaje) => { setEditOpen(false); invalidate(); setToast(mensaje) }}
      />

      <IsoMountDialog
        vm={vm}
        open={isoOpen}
        onClose={() => setIsoOpen(false)}
        onDone={(mensaje) => { setIsoOpen(false); invalidate(); setToast(mensaje) }}
      />

      <Dialog open={ipOpen} onClose={() => setIpOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t('vms.changeIp.title')}</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ mb: 2 }}>
            {t('vms.changeIp.warning')}
          </Alert>
          <Typography variant="body2" sx={{ mb: 1 }}>{t('vms.changeIp.current')} <code>{vm.network.ip_address || '—'}</code></Typography>
          <TextField select fullWidth size="small" label={t('vms.changeIp.new')} value={newIpId}
            onChange={(e) => setNewIpId(e.target.value)}>
            {(freeIpsQuery.data?.data || []).map((ip) => (
              <MenuItem key={ip.id} value={String(ip.id)}>{ip.ip_address}</MenuItem>
            ))}
          </TextField>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setIpOpen(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={!newIpId || reassignIpMutation.isPending}
            onClick={() => reassignIpMutation.mutate(Number(newIpId))}>{t('vms.changeIp.submit')}</Button>
        </DialogActions>
      </Dialog>

      {toast}
    </Box>
  )
}
