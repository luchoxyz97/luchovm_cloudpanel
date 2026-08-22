import { apiRequest, apiRequestWithMeta, apiDownload } from './client'
import type { AuthUser, Role } from '../auth/store'
import type { Periodo } from '../shared/constants'

// --- Auth ---------------------------------------------------------------

export interface LoginResponse {
  access_token: string
  refresh_token: string
  refresh_expires_at: string
  user: AuthUser
}

export interface RegisterBody {
  email: string
  password: string
  full_name: string
  locale?: string
  /**
   * El tema elegido —o detectado del sistema operativo— en la barra de la
   * pantalla de alta, para que la cuenta nazca con la preferencia puesta en vez
   * de con el default de la columna.
   */
  theme?: string
  promo_code?: string
  /** Token de reCAPTCHA. `undefined` cuando el panel no tiene captcha configurado. */
  captcha_token?: string
}

/** Verificar el correo. Los dos campos del promo vienen `null` si el código ya no servía. */
export interface VerifyResponse {
  verified: boolean
  promo_credits: number | null
  promo_code: string | null
}

export interface PasswordChangeResponse {
  access_token: string
  refresh_token: string
  refresh_expires_at: string
}

export const authApi = {
  login: (email: string, password: string, captcha_token?: string) =>
    apiRequest<LoginResponse>('/auth/login', { method: 'POST', body: { email, password, captcha_token } }),
  logout: (refresh_token: string) =>
    apiRequest('/auth/logout', { method: 'POST', body: { refresh_token } }),
  me: () => apiRequest<AuthUser>('/auth/me'),

  /**
   * Estos cuatro responden LO MISMO exista o no la cuenta, y eso no es una
   * limitación de la API: distinguir los casos convertiría al registro y a la
   * recuperación en un detector de direcciones registradas. El panel no puede
   * ofrecer más detalle del que recibe.
   */
  register: (body: RegisterBody) =>
    apiRequest<{ registered: boolean }>('/auth/register', { method: 'POST', body }),
  resendVerification: (email: string, captcha_token?: string) =>
    apiRequest<{ sent: boolean }>('/auth/verify/resend', { method: 'POST', body: { email, captcha_token } }),
  forgotPassword: (email: string, captcha_token?: string) =>
    apiRequest<{ sent: boolean }>('/auth/forgot', { method: 'POST', body: { email, captcha_token } }),
  resetPassword: (token: string, password: string) =>
    apiRequest<{ reset: boolean }>('/auth/reset', { method: 'POST', body: { token, password } }),

  verify: (token: string) =>
    apiRequest<VerifyResponse>('/auth/verify', { method: 'POST', body: { token } }),

  /** Devuelve tokens nuevos: la sesión actual sobrevive, las de otros dispositivos no. */
  changePassword: (current_password: string, new_password: string) =>
    apiRequest<PasswordChangeResponse>('/auth/password', { method: 'POST', body: { current_password, new_password } }),

  /** Auto-edición. `role`, `status` y `credits` ni siquiera existen en el schema del backend. */
  updateMe: (body: { full_name?: string, locale?: string, theme?: string }) =>
    apiRequest<AuthUser>('/auth/me', { method: 'PATCH', body }),

  /** La imagen ya viene redimensionada por el navegador (ver `resizeAvatar`). */
  setAvatar: (data_url: string) =>
    apiRequest<{ avatar_key: string }>('/auth/me/avatar', { method: 'PUT', body: { data_url } }),
  removeAvatar: () =>
    apiRequest<{ avatar_key: null }>('/auth/me/avatar', { method: 'DELETE' })
}

// --- VMs ------------------------------------------------------------------

export interface VmNetwork {
  bridge_id: number | null
  bridge_name: string | null
  mode: 'dedicated_ip' | 'nat_shared' | null
  ip_pool_id: number | null
  ip_address: string | null
  prefix_len: number | null
  netmask: string | null
  gateway: string | null
  mtu: number | null
  private_ip: string | null
  /** IP pública si la tiene; si no, la privada del bridge NAT. */
  effective_ip: string | null
  bridge: string | null
}

export type OsFamily = 'linux' | 'windows' | 'unknown'

export interface Vm {
  id: number
  libvirt_uuid: string
  name: string
  vcpus: number
  memory_mb: number
  disk_gb: number
  mac_address: string | null
  os_family: OsFamily
  os_name: string | null
  remote_port: number | null
  os_detected_at: string | null
  internet_egress: boolean
  admin_suspended: boolean
  suspend_reason: string | null
  spice_port: number | null
  managed: boolean
  /** Nombre del ISO montado en la bandeja de arranque, o `null` si está vacía. */
  mounted_iso: string | null
  /**
   * Si el XML de libvirt lo escribió el panel. En `false` (VMs adoptadas del
   * host) no se puede montar ni expulsar: regenerar ese XML borraría lo que se
   * configuró a mano. NO es lo mismo que `managed`, que una VM adoptada también
   * tiene en `true` una vez que el panel la administra.
   */
  xml_gestionado_por_panel: boolean
  last_known_state: string
  live_state?: string | null
  /**
   * Si el qemu-guest-agent contesta. Solo lo trae `GET /vms/:id` y solo con la
   * VM encendida (`desconocido` si no). Restablecer la contraseña en caliente y
   * reparar la red entran EXCLUSIVAMENTE por ese canal, así que sin él esas dos
   * acciones fallan seguro y no hay que ofrecerlas.
   */
  guest_agent?: 'ok' | 'ausente' | 'desconocido'
  owner: { id: number, email: string }
  /** Solo VMs Windows; `null` cuando no hay reconciliación de credenciales que reportar. */
  credentials?: CredentialsState | null
  /** `default_user` es el usuario administrativo de la imagen: `ubuntu`, `debian`, `Administrator`… */
  template: { id: number, name: string, os_family: OsFamily, default_user: string | null } | null
  network: VmNetwork
  /** `null` = VM a medida (recursos que no salen de ningún plan del catálogo). */
  plan: { id: number, name: string } | null
  /** Tarifa congelada al crear la VM: no cambia aunque cambie el precio del plan. */
  hourly_rate: number
  /** VM sin cargo (infraestructura propia). Sobrevive a los cambios de tamaño. */
  billing_exempt: boolean
  /**
   * Nació en una cuenta de prueba, así que se borra sola si esa cuenta se queda
   * sin saldo. La marca la apaga el primer pago aprobado, en todas las VMs del
   * usuario: dice «es una VM de prueba», no «alguna vez lo fue».
   */
  created_by_trial: boolean
  /**
   * Cuándo se borra, si ya está suspendida por deuda. `null` mientras no tenga
   * fecha — que es el estado normal de cualquier VM que sigue andando. Recargar
   * la reanima y lo devuelve a `null`.
   */
  trial_delete_after: string | null
  created_at: string
  updated_at: string
}

/** Adaptador de red tal como lo ve el huésped (vía qemu-guest-agent). */
export interface NetworkAdapter {
  name: string
  mac: string | null
  ip_address: string | null
  prefix_len: number | null
  netmask: string | null
  /** La que el panel le asignó: la que el huésped DEBERÍA tener. */
  gateway: string | null
  /**
   * La ruta por defecto que el huésped tiene puesta de verdad, sondeada por el
   * guest agent. `null` si no se pudo averiguar o si no tiene ninguna — que es
   * el caso que hay que poder ver: una VM con IP y sin salida se veía igual que
   * una sana, porque esta tabla mostraba lo que dice la base.
   */
  gateway_activo: string | null
  mtu: number | null
  bridge: string | null
  ipv6: string[]
  primary: boolean
}

export interface VmNetworkInfo {
  source: 'guest-agent' | 'panel'
  guest_agent: boolean
  mode: 'dedicated_ip' | 'nat_shared' | null
  bridge: string | null
  gateway: string | null
  mtu: number | null
  dns_servers: string[]
  /** `true` la ruta está puesta, `false` falta, `null` no se pudo comprobar. */
  gateway_aplicado: boolean | null
  adapters: NetworkAdapter[]
}

export interface ConnectionMethod {
  type: 'console' | 'serial' | 'rdp'
  label: string
  available: boolean
  host?: string
  /**
   * La dirección con la que se llega DESDE LA MISMA RED que el servidor, cuando
   * es otra que `host`.
   *
   * Sólo aparece en modo laboratorio con un nombre público cargado: ahí `host`
   * es ese nombre —que sirve desde afuera— y ésta es la del servidor en la LAN.
   * Hacen falta las dos porque el router típico no hace NAT loopback: desde la
   * casa el nombre puede no resolver hacia adentro, y desde afuera la dirección
   * de la LAN no funciona nunca.
   */
  lan_host?: string | null
  port?: number
  username?: string
  in_browser?: boolean
  /** Aclaración del método cuando no hay un destino externo que mostrar. */
  note?: string
  recommended?: boolean
}

export interface ConnectionInfo {
  os_family: OsFamily
  os_name: string | null
  os_detected_at: string | null
  /** `ubuntu`, `debian`, `redhat-based`… Mismo vocabulario que las plantillas. */
  os_variant: string | null
  /** Solo Windows: rama cliente o servidor, tal como la reporta el disco. */
  windows_branch: 'client' | 'server' | null
  /**
   * De dónde salió el dato. No valen lo mismo: `guest-agent` lo dijo el sistema
   * que está corriendo, `disk` es lo que hay instalado (que puede no ser lo que
   * arrancó), y `template` ni siquiera miró la máquina.
   */
  os_detected_source: 'guest-agent' | 'disk' | 'template' | null
  /**
   * Si el qemu-guest-agent responde. `desconocido` con la VM apagada, donde
   * preguntarlo no informa nada. Sin él no hay reconfiguración de red ni
   * reseteo de contraseña en caliente.
   */
  agente: 'ok' | 'ausente' | 'desconocido'
  methods: ConnectionMethod[]
}

/**
 * Consumo real de una VM. Cada métrica es `null` por separado cuando no se pudo
 * medir (VM apagada, sin guest agent, primera lectura de CPU): eso es «no se
 * sabe» y hay que mostrarlo así, no como 0.
 */
export interface VmUsage {
  running: boolean
  cpu: { percent: number, used_vcpus: number, total_vcpus: number } | null
  memory: { percent: number, used_mb: number, total_mb: number } | null
  disk: { percent: number, used_gb: number, total_gb: number, allocated_gb: number } | null
}

/**
 * Qué pasaría al aplicar una edición, sin aplicarla.
 *
 * Lo calcula el servidor y no el panel a propósito: las consecuencias salen de
 * las reglas de facturación y del cambio de red, y replicarlas acá sería
 * duplicar justo donde una copia se desincroniza.
 */
export interface EditPreview {
  aplicable: boolean
  /** Impedimentos: mientras haya alguno, no se puede confirmar. */
  problemas: string[]
  /** Consecuencias que conviene conocer pero no bloquean. */
  avisos: string[]
  /**
   * La excepción de superadministrador a la regla de cuentas de prueba, en dos
   * booleanos y no en una frase adentro de `avisos`: el diálogo necesita un
   * contrato para saber cuándo pedir la confirmación y cuándo mandar
   * `override_trial_ip`, y una cadena en español no lo es.
   *
   * `necesaria` es del DUEÑO de la VM (¿su cuenta es de prueba?); `disponible`
   * es de QUIEN MIRA (¿tiene el permiso para exceptuarla?).
   */
  excepcion_trial_ip: { necesaria: boolean, disponible: boolean }
  plan: { id: number, name: string } | null
  a_medida: boolean
  recursos: { vcpus: number, memory_mb: number, disk_gb: number }
  /** Tener o no IP pública, que es lo único que cambia acá: el bridge no se toca. */
  red: { tenia_publica: boolean, tendra_publica: boolean, cambia: boolean }
  puertos: Array<{
    id?: number
    public_port?: number
    private_port: number
    protocol: string
    kind: string
    label?: string | null
    efecto: string
  }>
  tarifa: {
    antes_por_hora: number
    despues_por_hora: number
    antes_por_mes: number
    despues_por_mes: number
  }
  renombra: { de: string, a: string } | null
}

/** Fase real del aprovisionamiento (la calcula el backend mirando el sistema). */
export interface ProvisioningStatus {
  phase: 'creando' | 'arrancando' | 'configurando' | 'lista' | 'detenida'
  percent: number
  detail: string
  ready: boolean
  /**
   * Si el qemu-guest-agent responde. Cuando es `false` el panel no puede mirar
   * dentro del huésped y el progreso no se puede confirmar automáticamente
   * (el host no alcanza los puertos de sus propias VMs).
   */
  guest_agent: boolean
  /**
   * Veredicto de la reconciliación de credenciales (solo VMs Windows).
   *
   * Va acá porque el diálogo de progreso es el único momento en que el usuario
   * tiene la contraseña delante. Que la VM esté `lista` y que la contraseña haya
   * quedado realmente puesta son dos cosas distintas: antes la segunda solo
   * existía en el journal del servidor, así que el panel mostraba la clave igual
   * y el usuario descubría que no entraba cuando ya no había forma de
   * recuperarla — no se persiste, a propósito.
   */
  credentials?: CredentialsState | null
}

/**
 * `inyectada` es del host (escribió la credencial en el disco antes del primer
 * arranque); `aplicada` la verificó el guest agent adentro del huésped, y
 * confirma dos hechos: que la contraseña entró y que la cuenta quedó habilitada.
 */
export interface CredentialsState {
  status: 'pendiente' | 'inyectada' | 'aplicada' | 'sin-agente' | 'fallo'
  detail: string | null
  at: string | null
}

export interface PortForward {
  id: number
  vm_id: number
  public_port: number
  private_port: number
  protocol: 'tcp' | 'udp'
  label: string | null
  kind: 'user' | 'system'
}

export const vmsApi = {
  list: (params: { page?: number, limit?: number, owner_id?: number, managed?: boolean } = {}) =>
    apiRequestWithMeta<Vm[]>('/vms', { query: { ...params, managed: params.managed === undefined ? undefined : String(params.managed) } }),
  get: (id: number) => apiRequest<Vm>(`/vms/${id}`),
  create: (body: Record<string, unknown>) =>
    apiRequest<Vm & {
      /** Se devuelve una única vez, al crear: el panel no la persiste. */
      initial_password?: string
      /** Usuario administrador de la plantilla (`vpscp`, `Administrator`…). */
      initial_user?: string | null
      provisioning_notes?: string
      /**
       * Puerto público ofuscado que mapea al 22/3389 interno. Solo con IP
       * dedicada: en NAT no hay nada que ofuscar y viene `null`.
       */
      obfuscated_ssh_port?: number | null
      /**
       * Puerto **publicado a internet**. `null` cuando la VM no tiene IP
       * pública: sin pública no se publica ningún puerto, que es el modelo.
       *
       * (Antes esto decía que en NAT traía «el 22/3389 real». No era cierto, y
       * esa mentira se colaba al correo del alta, donde el puerto salía «—».)
       */
      access_port?: number | null
    }>('/vms', { method: 'POST', body }),
  resize: (id: number, body: Record<string, unknown>) => apiRequest<Vm>(`/vms/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<void>(`/vms/${id}`, { method: 'DELETE' }),
  start: (id: number) => apiRequest<Vm>(`/vms/${id}/start`, { method: 'POST' }),
  shutdown: (id: number) => apiRequest<Vm>(`/vms/${id}/shutdown`, { method: 'POST' }),
  poweroff: (id: number) => apiRequest<Vm>(`/vms/${id}/poweroff`, { method: 'POST' }),
  reboot: (id: number) => apiRequest<Vm>(`/vms/${id}/reboot`, { method: 'POST' }),
  suspend: (id: number, reason?: string) => apiRequest<Vm>(`/vms/${id}/suspend`, { method: 'POST', body: { reason } }),
  resume: (id: number) => apiRequest<Vm>(`/vms/${id}/resume`, { method: 'POST' }),
  /**
   * Reinstala la MISMA plantilla sobre el disco de la VM. Devuelve la contraseña
   * nueva una sola vez, igual que el alta.
   *
   * `confirm` tiene que ser el nombre exacto de la VM y lo exige el servidor: la
   * confirmación del diálogo no protege de una llamada directa a la API.
   */
  reinstall: (id: number, confirm: string, ssh_public_key?: string) =>
    apiRequest<Vm & {
      initial_password: string
      initial_user: string
      obfuscated_ssh_port?: number | null
      access_port?: number | null
      reinstalled: true
    }>(`/vms/${id}/reinstall`, { method: 'POST', body: { confirm, ssh_public_key } }),
  /**
   * Monta un ISO como medio de arranque prioritario.
   *
   * `restart_now` apaga y enciende la VM de verdad. Un «Reiniciar» normal NO
   * alcanza: es un reset dentro del mismo proceso QEMU y no relee la
   * configuración, así que el cambio no se aplicaría.
   */
  mountIso: (id: number, isoFilename: string, restartNow: boolean) =>
    apiRequest<Vm & { restarted: boolean }>(`/vms/${id}/iso`, {
      method: 'POST', body: { iso_filename: isoFilename, restart_now: restartNow }
    }),
  /** Expulsa el ISO y devuelve la prioridad de arranque al disco interno. */
  ejectIso: (id: number, restartNow: boolean) =>
    apiRequest<Vm & { restarted: boolean }>(`/vms/${id}/iso`, {
      method: 'DELETE', body: { restart_now: restartNow }
    }),
  /**
   * Restablece la contraseña de acceso de la VM y la devuelve una sola vez.
   *
   * `mode` dice por dónde se aplicó: `online` (VM encendida, por el guest agent)
   * u `offline` (VM apagada, el host escribió en el disco). En Windows sólo hay
   * camino online — ver el comentario del endpoint.
   */
  resetPassword: (id: number, confirm: string, current_password?: string) =>
    apiRequest<{
      status: string
      mode: 'online' | 'offline'
      username: string
      password: string
      /** Puerto **publicado**; `null` sin IP pública. Es el que va en el comando de acceso. */
      access_port: number | null
      notes: string | null
    }>(`/vms/${id}/password/reset`, { method: 'POST', body: { confirm, current_password } }),
  transfer: (id: number, to_user_id: number) => apiRequest<Vm>(`/vms/${id}/transfer`, { method: 'POST', body: { to_user_id } }),
  reassignIp: (id: number, ip_pool_id: number) =>
    apiRequest<Vm & { warning?: string }>(`/vms/${id}/ip`, { method: 'PATCH', body: { ip_pool_id } }),
  networkInfo: (id: number) => apiRequest<VmNetworkInfo>(`/vms/${id}/network`),
  /** Progreso real del alta: alimenta la barra del diálogo de aprovisionamiento. */
  provisioning: (id: number) => apiRequest<ProvisioningStatus>(`/vms/${id}/provisioning`),
  /** Reaplica la config de red dentro del huésped (Windows) vía guest agent. */
  reapplyNetwork: (id: number) =>
    apiRequest<{ status: 'ok' | 'reparada', detail?: string }>(`/vms/${id}/network/reapply`, { method: 'POST' }),
  connection: (id: number) => apiRequest<ConnectionInfo>(`/vms/${id}/connection`),
  detectOs: (id: number) => apiRequest<{ family: OsFamily, name: string | null, source: string, vm: Vm }>(`/vms/${id}/detect-os`, { method: 'POST' }),
  usage: (id: number) => apiRequest<VmUsage>(`/vms/${id}/usage`),
  editPreview: (id: number, body: Record<string, unknown>) =>
    apiRequest<EditPreview>(`/vms/${id}/edit-preview`, { method: 'POST', body }),
  listPorts: (id: number) => apiRequest<PortForward[]>(`/vms/${id}/ports`),
  openPort: (id: number, body: Record<string, unknown>) => apiRequest<PortForward>(`/vms/${id}/ports`, { method: 'POST', body }),
  closePort: (id: number, portId: number) => apiRequest<void>(`/vms/${id}/ports/${portId}`, { method: 'DELETE' }),
  setEgress: (id: number, enabled: boolean) => apiRequest<Vm>(`/vms/${id}/egress`, { method: 'PATCH', body: { enabled } }),
  consoleTicket: (id: number, kind: 'console' | 'serial') => apiRequest<{ ticket: string, ws_url: string }>(`/vms/${id}/console/ticket`, { method: 'POST', body: { kind } }),
  /**
   * El .rdp requiere el header Authorization, así que no puede bajarse con un
   * `<a href>` pelado (así estaba antes y devolvía 401): se baja por fetch y se
   * entrega como blob.
   */
  downloadRdp: (id: number, vmName: string) => apiDownload(`/vms/${id}/rdp`, `${vmName}.rdp`),

  // --- Armado de plantillas ---
  /**
   * Monta el kit de aprovisionamiento y enciende la VM. Devuelve el comando que
   * hay que correr adentro: no se dispara solo porque el canal que lo dispararía
   * —el agente de invitado— es una de las cosas que el kit instala.
   */
  prepareTemplate: (id: number) =>
    apiRequest<{ kit_iso_path: string, os_family: 'linux' | 'windows', comando: string }>(
      `/vms/${id}/prepare-template`, { method: 'POST' }),
  /** Teclea adentro de la VM por `send-key`: funciona sin red, sin puertos y sin agente. */
  type: (id: number, body: { text?: string, key?: string }) =>
    apiRequest<{ caracteres?: number, tecla?: string }>(`/vms/${id}/type`, { method: 'POST', body }),
  publishPreview: (id: number) => apiRequest<PublishPreflight>(`/vms/${id}/publish-template/preview`),
  /** Responde 202: el trabajo arranca y se sigue por `templatesApi.build(id)`. */
  publishTemplate: (id: number, body: Record<string, unknown>) =>
    apiRequest<TemplateBuild>(`/vms/${id}/publish-template`, { method: 'POST', body })
}

// --- Templates --------------------------------------------------------------

export interface OsTemplate {
  id: number
  name: string
  os_family: 'linux' | 'windows'
  os_variant: string
  logo_url: string | null
  image_path: string
  min_disk_gb: number
  min_memory_mb: number
  default_user: string | null
  provisioner: string
  /**
   * Rama de Windows. `null` en Linux, donde la pregunta no significa nada.
   *
   * No es cosmético: en la rama `client` la cuenta `Administrator` integrada
   * llega deshabilitada (la apaga `capisp.dll` en cada `specialize`), y los
   * `Skip*OOBE` rompen los `FirstLogonCommands` del build de la plantilla.
   */
  windows_branch: 'client' | 'server' | null
  enabled: boolean
  image_exists?: boolean
}

/**
 * Veredicto de «¿esta VM se puede publicar como plantilla?».
 *
 * `problemas` bloquea y `avisos` no: la misma separación que usa el preview de
 * edición de VMs. Los avisos son lo que hace útil esta pantalla — «esta imagen
 * no trae cloud-init» es un problema que antes se descubría con el cliente
 * adentro.
 */
export interface PublishPreflight {
  problemas: string[]
  avisos: string[]
  sugerido: {
    name: string
    os_family: 'linux' | 'windows'
    os_variant: string | null
    windows_branch: 'client' | 'server' | null
    provisioner: 'cloud-init' | 'cloudbase-init' | 'none'
    min_disk_gb: number
    min_memory_mb: number
    default_user: string | null
  } | null
  disco: { virtual_gb: number | null, asignado_bytes: number | null, tiene_backing_file: boolean }
  espacio: { libre_bytes: number | null, alcanza: boolean | null }
}

/** Una publicación en curso o terminada. Es lo que alimenta la barra de progreso. */
export interface TemplateBuild {
  id: number
  kind: 'publicacion' | 'build_windows'
  vm_id: number | null
  vm_name: string | null
  template_id: number | null
  state: 'instalando' | 'preparando' | 'convirtiendo' | 'sellando' | 'publicando' | 'listo' | 'error'
  percent: number
  detail: string | null
  error: string | null
  image_path: string | null
  size_bytes: number | null
  started_at: string
  finished_at: string | null
}

/**
 * Una edición adentro de un ISO de instalación de Windows, con la rama, los
 * drivers virtio y la clave GVLK **ya deducidos** de ella.
 *
 * Es lo que reemplaza a los cuatro argumentos sueltos de `make-unattend.sh`,
 * donde equivocarse no daba ningún síntoma hasta que la imagen estaba construida
 * horas después.
 */
export interface WindowsEdition {
  index: number
  name: string
  edition_id: string | null
  rama: 'client' | 'server'
  build: number | null
  virtio_dir: string | null
  /** El ISO de virtio de este host trae drivers para esta versión. */
  virtio_disponible: boolean
  /** `null` si no está en la tabla de claves públicas: hay que pegarla a mano. */
  gvlk: string | null
  /** El desatendido está probado en esta familia (Windows 10 / Server 2016+). */
  probado: boolean
}

export const templatesApi = {
  list: () => apiRequest<OsTemplate[]>('/templates'),
  editions: (isoFilename: string) =>
    apiRequest<WindowsEdition[]>(`/templates/isos/${encodeURIComponent(isoFilename)}/editions`),
  startBuild: (body: Record<string, unknown>) =>
    apiRequest<TemplateBuild>('/templates/builds', { method: 'POST', body }),
  builds: (active?: boolean) =>
    apiRequest<TemplateBuild[]>('/templates/builds', { query: active ? { active: 'true' } : undefined }),
  build: (id: number) => apiRequest<TemplateBuild>(`/templates/builds/${id}`),
  create: (body: Record<string, unknown>) => apiRequest<OsTemplate>('/templates', { method: 'POST', body }),
  update: (id: number, body: Record<string, unknown>) => apiRequest<OsTemplate>(`/templates/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<void>(`/templates/${id}`, { method: 'DELETE' })
}

// --- IP pool ------------------------------------------------------------

export interface IpPoolEntry {
  id: number
  ip_address: string
  prefix_len: number
  gateway: string
  mtu: number
  status: 'free' | 'assigned' | 'reserved'
  assigned_vm_id: number | null
  vm_name?: string
  notes?: string | null
  /**
   * Es la dirección con la que salen a internet las máquinas en NAT compartida.
   * Se calcula en cada listado a partir de `network_bridges.nat_gateway_ip`, que
   * es la fuente de verdad: no hay columna en `ip_pool` que pueda contradecirla.
   */
  nat_egress?: boolean
}

export const ipPoolApi = {
  list: (status?: string) => apiRequestWithMeta<IpPoolEntry[]>('/ip-pool', { query: { status } }),
  // El alta AVISA SIEMPRE que la ruta /32 no queda persistida en wg0.conf: el
  // panel no toca ese archivo. Sin mostrar esto, la IP anda hasta el reboot.
  create: (body: Record<string, unknown>) =>
    apiRequest<IpPoolEntry & { warning?: string }>('/ip-pool', { method: 'POST', body }),
  /**
   * `nat_egress: true` designa esta IP como la salida a internet de la NAT
   * compartida. Sólo se manda para MARCARLA: el backend rechaza `false`, porque
   * dejar el bridge sin dirección de salida deja a las VMs sin internet.
   */
  update: (id: number, body: Record<string, unknown>) =>
    apiRequest<IpPoolEntry & { warning?: string }>(`/ip-pool/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<void>(`/ip-pool/${id}`, { method: 'DELETE' })
}

// --- Users ----------------------------------------------------------------

export interface UserRow {
  id: number
  email: string
  full_name: string
  status: 'active' | 'suspended'
  credits: number
  /**
   * Cuenta de prueba: todavía no hizo ninguna compra por la pasarela. Lo único
   * que cambia es que no puede pedir una IP pública dedicada. Se apaga solo con
   * el primer pago aprobado; el interruptor de la ficha existe para el caso
   * inverso —conceder a mano— y no para restringir.
   */
  is_trial: boolean
  role: { id: number, slug: string, name: string }
}

/**
 * Resumen de facturación de un usuario. Reemplazó al viejo informe de cuota:
 * lo que limita a alguien ya no es un tope de recursos sino su saldo.
 */
export interface BillingSummary {
  balance: number
  currency: string
  currency_position: 'prefix' | 'suffix'
  suspend_below: number
  /**
   * Cuánto saldo hace falta por cada crédito/hora de tarifa para poder crear.
   * Es un ciclo de cobro expresado en horas: con la cadencia de un minuto, 1/60.
   * Lo manda el servidor porque sale de su configuración, no de una constante
   * que el navegador pueda conocer.
   */
  min_hours_to_create: number
  /**
   * La cuenta todavía no hizo ninguna compra. Viaja acá y no en el usuario de la
   * sesión porque esta respuesta ya es «las condiciones económicas de la cuenta»,
   * que es exactamente lo que el trial es.
   */
  is_trial: boolean
  /**
   * El consumo por hora, y solo ese.
   *
   * Venían también `minute_burn`, `daily_burn` y `monthly_burn` —el mismo número
   * por un factor de tabla—, y con la unidad de venta elegible la lista tendría
   * que crecer una entrada por unidad. La conversión la hace
   * `useUnidadDePrecio`, que ya tiene la tabla.
   */
  hourly_burn: number
  /** `null` = sin consumo, o sea autonomía indefinida. */
  runway_hours: number | null
  usage: { vms: number, vcpus: number, memory_mb: number, disk_gb: number }
}

/**
 * Techo de `?limit` que acepta la API. Pedir más devuelve **400**, no una lista
 * recortada: los listados que pedían 200 no cargaban nunca, y con pocos
 * registros una lista vacía no se distingue de "todavía no hay nada".
 *
 * Vive acá para que backend y frontend no puedan volver a desincronizarse sin
 * que se note (ver `listQuerySchema` en `backend/src/routes/users.js`).
 */
export const MAX_PAGE_LIMIT = 100

export const usersApi = {
  list: (params: { status?: string, role?: string, q?: string, page?: number, limit?: number } = {}) =>
    apiRequestWithMeta<UserRow[]>('/users', { query: params }),
  create: (body: Record<string, unknown>) => apiRequest<UserRow>('/users', { method: 'POST', body }),
  update: (id: number, body: Record<string, unknown>) => apiRequest<UserRow>(`/users/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<void>(`/users/${id}`, { method: 'DELETE' }),
  usage: (id: number) => apiRequest<BillingSummary>(`/users/${id}/usage`)
}

// --- Planes y facturación --------------------------------------------------

export interface Plan {
  id: number
  name: string
  description: string | null
  vcpus: number
  memory_mb: number
  disk_gb: number
  /**
   * La tarifa, siempre por hora: es la unidad en la que se guarda y se cobra.
   * Para mostrarla en la unidad de venta del panel va `useUnidadDePrecio`.
   */
  price_per_hour: number
  /**
   * Precio de la IP pública SOLO para este plan. `null` = el plan no opina y
   * sigue al global de facturación, que no es lo mismo que 0 ("la IP va
   * incluida"). Para mostrar un precio usá siempre `effective_*`: la regla de
   * herencia la resuelve el servidor.
   */
  price_per_public_ip_hour: number | null
  effective_public_ip_price_per_hour: number
  enabled: boolean
  /**
   * Si una cuenta de prueba puede elegirlo. Distinto de `enabled`, que saca el
   * plan del catálogo: este lo deja a la vista pero sin poder elegirse.
   */
  trial_allowed: boolean
  /**
   * Ya resuelto para **quien pregunta**: `false` cuando el que mira es una cuenta
   * de prueba y el plan no la admite.
   *
   * Viene calculado del servidor y no se deduce en la pantalla, porque el
   * frontend no tiene forma confiable de saber si el usuario es trial —
   * `AuthUser` no trae el flag y el `reason` de `/network/options` está
   * enmascarado por precedencia.
   */
  selectable: boolean
  /** Por qué no se puede elegir. `null` cuando sí se puede. */
  not_selectable_reason: 'trial' | null
  sort_order: number
}

export interface BillingSettings {
  price_per_vcpu_hour: number
  price_per_gb_ram_hour: number
  price_per_gb_disk_hour: number
  price_per_public_ip_hour: number
  /**
   * Por RED, no por integrante ni por máquina alcanzada. El backend lo devuelve
   * y lo acepta desde que la VPN es facturable; faltaba acá, así que la pantalla
   * de precios no tenía cómo editarlo y quedaba clavado en 0 para siempre.
   */
  price_per_vpn_network_hour: number
  /** Cuánta PLATA cuesta un crédito. En 0, la compra no se ofrece. */
  credit_price: number
  /**
   * Cómo se carga saldo: cobrando por pasarela, o no.
   *
   * El camino manual NO se elige acá: se **deriva**. Aparece si y sólo si la
   * pasarela no está disponible —apagada, sin token, o sin precio—, porque es un
   * respaldo y no una opción paralela.
   *
   * Apagar la pasarela ACÁ y no vaciando `MP_ACCESS_TOKEN` es lo que deja el
   * barrido de pendientes andando: sin token, un pago hecho un minuto antes del
   * apagado no se acredita nunca.
   */
  topup_mode: 'gateway' | 'manual'
  /** Cómo pedir la recarga a mano. En `null` el panel muestra un texto genérico. */
  manual_topup_instructions: string | null
  /** Moneda real de cobro (ARS). NO es `currency`, que es la etiqueta interna. */
  payment_currency: string
  min_topup_credits: number
  max_topup_credits: number
  currency: string
  /**
   * Dónde va la etiqueta respecto del número. «créditos» va detrás y «$»
   * delante, y del texto no se puede deducir sin adivinar.
   */
  currency_position: 'prefix' | 'suffix'
  /**
   * En qué unidad de tiempo se escribe y se muestra un precio en este panel.
   *
   * **No cambia lo que se cobra**: la tarifa se guarda por hora y se cobra
   * prorrateada por segundo. Un plan de 10 por mes pasa a leerse 0,0137 por hora
   * y sigue costando exactamente lo mismo.
   *
   * Va junto a `currency_position` porque es la misma clase de decisión: cómo se
   * escribe un importe en este panel. No se lee directo desde una pantalla — va
   * `useUnidadDePrecio`, que además trae los formateadores.
   */
  price_unit: Periodo
  suspend_below: number
}

export interface CreditTransaction {
  id: number
  amount: number
  balance_after: number
  kind: 'topup' | 'charge' | 'adjustment' | 'refund'
  vm_id: number | null
  vm_name: string | null
  description: string | null
  created_at: string
}

export const plansApi = {
  list: () => apiRequest<Plan[]>('/plans'),
  create: (body: Record<string, unknown>) => apiRequest<Plan>('/plans', { method: 'POST', body }),
  update: (id: number, body: Record<string, unknown>) => apiRequest<Plan>(`/plans/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<{ deleted: boolean }>(`/plans/${id}`, { method: 'DELETE' })
}

export const billingApi = {
  me: () => apiRequest<BillingSummary>('/billing/me'),
  transactions: (id: number, params: { page?: number, limit?: number } = {}) =>
    apiRequestWithMeta<CreditTransaction[]>(`/billing/users/${id}/transactions`, { query: params }),
  /**
   * `exit_trial` saca a la cuenta del trial en la MISMA transacción que el
   * movimiento. El backend sólo lo honra si además es una recarga positiva
   * (`debeSalirDeTrial`): un reembolso o un ajuste negativo no habilitan una IP
   * pública aunque la casilla venga tildada.
   */
  addCredits: (id: number, body: { amount: number, kind?: string, description?: string, exit_trial?: boolean }) =>
    apiRequest<BillingSummary>(`/billing/users/${id}/credits`, { method: 'POST', body }),
  settings: () => apiRequest<BillingSettings>('/billing/settings'),
  updateSettings: (body: Partial<BillingSettings>) =>
    apiRequest<BillingSettings>('/billing/settings', { method: 'PUT', body })
}

// --- Audit ----------------------------------------------------------------

export interface AuditEntry {
  id: number
  actor_user_id: number | null
  action: string
  target_type: string | null
  target_id: number | null
  details: unknown
  source_ip: string | null
  created_at: string
}

export const auditApi = {
  list: (params: { action?: string, target_type?: string, target_id?: number, actor_id?: number, page?: number, limit?: number } = {}) =>
    apiRequestWithMeta<AuditEntry[]>('/audit', { query: params })
}

/** Un rol con su catálogo de permisos, tal como lo devuelve `GET /roles`. */
export interface RoleDetail extends Role {
  description: string | null
  permissions: string[]
}

/**
 * Los roles salen de la tabla `roles`, no de una lista escrita a mano: es la
 * misma fuente contra la que el backend valida en `resolveRole`, así que el
 * selector no puede ofrecer algo que termine en 403.
 */
export const rolesApi = {
  list: () => apiRequest<RoleDetail[]>('/roles')
}

// --- Network bridges ------------------------------------------------------

export interface NetworkBridge {
  id: number
  name: string
  mode: 'dedicated_ip' | 'nat_shared'
  subnet_cidr: string | null
  gateway_ip: string
  mtu: number
  nat_gateway_ip: string | null
  is_default: boolean
  enabled: boolean
  notes: string | null
  link_exists: boolean
}

export const bridgesApi = {
  list: (enabled?: boolean) => apiRequest<NetworkBridge[]>('/network/bridges', { query: { enabled: enabled === undefined ? undefined : String(enabled) } }),
  create: (body: Record<string, unknown>) => apiRequest<NetworkBridge>('/network/bridges', { method: 'POST', body }),
  update: (id: number, body: Record<string, unknown>) => apiRequest<NetworkBridge>(`/network/bridges/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<void>(`/network/bridges/${id}`, { method: 'DELETE' })
}

/**
 * Lo que el asistente de alta necesita saber de la red. NO es un `NetworkBridge`
 * recortado: es otro recurso, y a propósito. Al usuario no le interesa qué
 * bridges hay —ni tiene por qué saber que existe un `vmlan`—, le interesa si
 * puede pedir una IP pública y cuánto cuesta. Así la topología (subredes,
 * gateways, la IP de salida compartida) nunca sale del backend, y el asistente
 * no necesita `network.bridges.read`, que es un permiso de infraestructura.
 */
export interface NetworkOptions {
  public_ip: {
    available: boolean
    /**
     * Por qué no está disponible, o `null` si lo está. Hace falta porque los
     * motivos no se arreglan igual: `trial` se resuelve comprando créditos,
     * `no_ips` esperando a que se libere una, y `no_bridge` avisándole a un
     * administrador. Con solo el booleano, la pantalla mostraba el mensaje de
     * "no hay IPs libres" en los tres casos.
     *
     * `disabled` es el operador apagando la oferta entera, y es el único que no
     * se destraba ni pagando ni esperando: hay que preguntarle a él. Por eso el
     * backend lo devuelve con prioridad sobre los otros tres.
     *
     * `homelab` es distinto de todos los demás y por eso el backend lo devuelve
     * primero: no describe una situación sino la naturaleza del panel. En un
     * panel sobre red privada no hay pool, no hay bridge dedicado y no hay nada
     * que se destrabe pagando, esperando ni preguntando.
     */
    reason: 'trial' | 'no_ips' | 'no_bridge' | 'disabled' | 'homelab' | null
    /** Siempre por hora. La unidad de venta la aplica `useUnidadDePrecio`. */
    price_per_hour: number
    /** Solo para quien administra el pool: al usuario le alcanza `available`. */
    free_ips?: number
  }
  private: { available: boolean }
  operation_mode: OperationMode
}

/**
 * Cómo está armado este panel.
 *
 * `provider`: el modelo original —pool de IPv4 públicas, cada VM con la suya.
 * `homelab`: NAT puro sobre una red privada, sin ninguna dirección pública; se
 * publica en la dirección del servidor dentro de la red.
 *
 * No es una preferencia de presentación: cambia qué existe. Media docena de
 * pantallas preguntan por esto antes de ofrecer algo.
 */
export type OperationMode = 'provider' | 'homelab'

/** Lo que ve cualquier sesión. Los detalles de la red son de quien puede cambiarlos. */
export interface OperationModeInfo {
  operation_mode: OperationMode
  /**
   * Dónde salen publicados los puertos, en modo laboratorio. Es exactamente lo
   * que el usuario escribe en su cliente de SSH para entrar a su máquina, así
   * que se publica a cualquier sesión: esconderlo dejaría al panel publicando un
   * puerto sin decir dónde. En modo proveedor va `null` —ahí la dirección es la
   * de cada VM, y esa la muestra el detalle de la VM.
   */
  publish_address: string | null
  /**
   * Con qué dirección se llega DESDE INTERNET: un dominio o un DDNS. Sólo en
   * modo laboratorio, y opcional.
   *
   * Es el par de `publish_address` y no su reemplazo: aquella es donde el
   * firewall recibe —una IPv4, porque va cruda adentro de una regla de
   * nftables— y ésta es lo que se le dice a una persona. En una casa son
   * distintas: se recibe en `192.168.15.2` y se llega desde afuera por
   * `casa.duckdns.org`, si el operador reenvió el puerto en su router.
   */
  public_hostname: string | null
  offers_public_ip: boolean
}

/** Lo demás sólo llega con `network.mode.manage`. */
export interface OperationModeSettings extends OperationModeInfo {
  operation_mode_changed_at?: string | null
  /**
   * Los valores CRUDOS de la fila. Vacío significa «usá el default del modo», y
   * el formulario tiene que poder distinguirlo de «cargado con el mismo valor
   * que el default»: si mostrara los resueltos, guardar sin tocar nada
   * convertiría cada default en un valor fijo.
   */
  uplink_interface?: string | null
  publish_address_raw?: string | null
  public_hostname_raw?: string | null
  trusted_cidrs?: string | null
  public_port_max?: number | null
  reserved_host_ports?: string | null
  vpn_endpoint_host?: string | null
  vpn_mtu?: number | null
  /** Y los que de verdad están rigiendo, para poder mostrarlos al lado. */
  effective?: {
    uplink_interface: string | null
    publish_address: string | null
    public_hostname: string | null
    trusted_cidrs: string[]
    public_port_max: number
    reserved_host_ports: number[]
    vpn_endpoint_host: string
    vpn_mtu: number
    uses_masquerade: boolean
    uses_mark_routing: boolean
  }
}

export interface HostInterface {
  name: string
  up: boolean
  addresses: Array<{ address: string, prefix_len: number }>
}

/**
 * Cuánto hierro le queda al servidor.
 *
 * Mismo criterio que `NetworkOptions`: el asistente necesita saber si un plan
 * entra para poder deshabilitarlo y explicar por qué, en vez de dejar completar
 * el formulario y fallar con un 409 al confirmar.
 *
 * `host`, `comprometido` y `topes` son opcionales porque **solo llegan con
 * `settings.manage`**. Cuánto tiene el servidor en total es información de
 * infraestructura; al usuario le alcanza con `disponible`, igual que con
 * `free_ips` del pool de IPs.
 */
export interface HostCapacity {
  enabled: boolean
  can_create: boolean
  disponible: { vcpus: number, memory_mb: number, disk_gb: number }
  host?: { vcpus: number, memory_mb: number, disk_free_gb: number, disk_total_gb: number }
  comprometido?: { vms: number, vcpus: number, memory_mb: number, disk_gb: number }
  topes?: CapacityLimits
}

export interface CapacityLimits {
  enabled: boolean
  max_vcpus: number
  max_memory_mb: number
  max_disk_gb: number
  min_free_disk_gb: number
}

/** Ajustes de presentación del panel. */
export interface AppSettings {
  panel_name: string
  /**
   * El isotipo que va al lado del nombre en la barra.
   *
   * `null` significa **sin ícono**, y es un estado legítimo, no un error: la
   * barra queda mostrando solo el nombre. Puede ser una ruta del propio panel
   * (`/isotipo.png`, que es lo que siembra la migración) o una URL http/https a
   * cualquier lado.
   */
  logo_url: string | null
  /** A dónde escribir. `null` si no hay ninguna dirección cargada. */
  support_email: string | null
  /**
   * En `/settings/public` esto ya viene combinado con "¿hay SMTP?": si el correo
   * no está configurado llega en `false` aunque el interruptor esté prendido,
   * porque sin correo el alta no puede completarse nunca.
   */
  registration_enabled: boolean
  /** Separados por coma. `null` o vacío = cualquier dominio, no ninguno. */
  allowed_email_domains: string | null
  /**
   * Cuántas VMs puede tener a la vez una cuenta de prueba. `0` = sin tope, la
   * misma convención que los topes de recarga.
   *
   * Opcional porque **no viaja en `/settings/public`**: es política interna y esa
   * respuesta es anónima. Solo llega por `GET /settings`, detrás de
   * `settings.manage`.
   */
  trial_max_vms?: number
  /**
   * Cuántas horas sobrevive una VM de prueba después de que la suspenden por
   * falta de saldo. `0` = no se borra nunca. Igual que la de arriba, solo llega
   * por `GET /settings`.
   */
  trial_delete_after_hours?: number
  /**
   * `provider: null` = no hay captcha configurado y no hay que cargar nada.
   * La clave del sitio es pública por diseño: viaja en el HTML de cualquier
   * página con reCAPTCHA. La secreta no sale nunca del backend.
   */
  captcha: { provider: 'recaptcha' | null, site_key: string | null }
}

/** Diagnóstico del captcha, para Ajustes. Nunca incluye la clave secreta. */
export interface CaptchaStatus {
  configured: boolean
  provider: 'recaptcha' | null
  site_key: string | null
  min_score: number
  fail_open: boolean
}

/** Diagnóstico del correo saliente. Nunca incluye la contraseña. */
export interface SmtpStatus {
  configured: boolean
  host: string | null
  port: number
  secure: boolean
  user_masked: string | null
  has_password: boolean
  tls_reject_unauthorized: boolean
  from: string | null
  reply_to: string | null
  panel_public_url: string | null
}

export interface EmailTemplate {
  template_key: string
  locale: 'es' | 'en'
  subject: string
  body_html: string
  updated_at: string | null
  descripcion: string | null
  variables: string[]
  /** Si difiere del texto que trae el panel. Para ofrecer "restaurar" solo en esas. */
  personalizada: boolean
  avisos?: string[]
}

export const settingsApi = {
  /**
   * Sin autenticar a propósito: la pantalla de login muestra el nombre del
   * panel y la de cuenta suspendida el correo de contacto — hacen falta antes
   * de que exista un token, o justo cuando ya dejó de existir. El registro se
   * suma por lo mismo: el botón "Crear cuenta" tiene que saber si mostrarse.
   */
  public: () => apiRequest<AppSettings>('/settings/public'),
  get: () => apiRequest<AppSettings>('/settings'),
  update: (body: Partial<AppSettings>) => apiRequest<AppSettings>('/settings', { method: 'PUT', body }),

  smtp: () => apiRequest<SmtpStatus>('/settings/smtp'),
  captcha: () => apiRequest<CaptchaStatus>('/settings/captcha'),
  /** Único envío síncrono del panel, y siempre a la propia dirección. */
  smtpTest: (body?: { template_key?: string, locale?: string }) =>
    apiRequest<{ to: string, message_id: string, response: string }>('/settings/smtp/test', { method: 'POST', body: body || {} }),

  templates: () => apiRequest<EmailTemplate[]>('/settings/email-templates'),
  saveTemplate: (key: string, locale: string, body: { subject: string, body_html: string }) =>
    apiRequest<EmailTemplate>(`/settings/email-templates/${key}/${locale}`, { method: 'PUT', body }),
  resetTemplate: (key: string, locale: string) =>
    apiRequest<EmailTemplate>(`/settings/email-templates/${key}/${locale}/reset`, { method: 'POST' }),
  /** Previsualiza el BORRADOR del editor: no toca la base ni envía nada. */
  previewTemplate: (body: { template_key: string, locale: string, subject: string, body_html: string }) =>
    apiRequest<{ subject: string, html: string, text: string }>('/settings/email-templates/preview', { method: 'POST', body })
}

// --- Códigos promocionales -----------------------------------------------

export interface PromoCode {
  id: number
  code: string
  credits: number
  description: string | null
  enabled: boolean
  /** Tope global de canjes. `null` = sin límite. */
  max_uses: number | null
  /**
   * Cuántas veces puede canjearlo **una misma cuenta**. `null` = sin límite.
   *
   * Es independiente del global: un código puede admitir 1000 canjes en total y
   * 3 por cuenta, o al revés.
   */
  max_uses_per_user: number | null
  uses_count: number
  expires_at: string | null
  created_at: string
  /** Derivado en el backend, para no recalcular la regla en dos lados. */
  agotado: boolean
}

export interface PromoRedemption {
  id: number
  code_text: string
  credits: number
  created_at: string
  email: string | null
  full_name: string | null
}

export const promoCodesApi = {
  /** Canje desde la cuenta. No depende de que haya pasarela configurada. */
  redeem: (code: string) =>
    apiRequest<{ code: string, credits: number }>('/promo-codes/redeem', { method: 'POST', body: { code } }),
  list: () => apiRequest<PromoCode[]>('/promo-codes'),
  suggest: () => apiRequest<{ code: string }>('/promo-codes/suggest'),
  create: (body: Record<string, unknown>) => apiRequest<PromoCode>('/promo-codes', { method: 'POST', body }),
  update: (id: number, body: Record<string, unknown>) => apiRequest<PromoCode>(`/promo-codes/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest<void>(`/promo-codes/${id}`, { method: 'DELETE' }),
  redemptions: (id: number) => apiRequest<PromoRedemption[]>(`/promo-codes/${id}/redemptions`)
}

// --- Soporte ---------------------------------------------------------------

export type TicketStatus = 'open' | 'answered' | 'closed'
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent'
export type TicketCategory = 'general' | 'billing' | 'network' | 'vm' | 'abuse' | 'other'

export interface TicketAttachment {
  id: number
  message_id: number
  filename: string
  mime_type: string
  byte_size: number
}

export interface TicketMessage {
  id: number
  body: string
  author_role: 'user' | 'staff'
  author_user_id: number | null
  author_name: string | null
  author_avatar_key: string | null
  /** El backend NUNCA manda estos mensajes a quien no es del equipo. */
  internal_note: boolean
  created_at: string
  attachments: TicketAttachment[]
}

export interface Ticket {
  id: number
  user_id: number
  vm_id: number | null
  /** Copia del nombre: sobrevive al borrado de la VM. */
  vm_name_snapshot: string | null
  subject: string
  category: TicketCategory
  priority: TicketPriority
  status: TicketStatus
  assigned_admin_id: number | null
  last_message_at: string
  closed_at: string | null
  created_at: string
  user_email?: string | null
  user_name?: string | null
  user_avatar_key?: string | null
  messages?: TicketMessage[]
}

/** Lo que manda el navegador: la imagen ya comprimida. */
export interface AdjuntoSubida {
  filename?: string
  data_url: string
}

/**
 * Filtros del listado.
 *
 * La firma de índice es lo que la hace asignable a `RequestOptions['query']`:
 * TypeScript no acepta una interfaz con propiedades concretas donde se espera un
 * `Record<string, …>`, aunque todos sus campos sean compatibles. Los campos
 * nombrados igual sirven: son los que autocompletan y los que se verifican.
 */
export interface TicketFiltros {
  status?: TicketStatus
  priority?: TicketPriority
  category?: TicketCategory
  q?: string
  user_id?: number
  assigned_to?: number
  page?: number
  limit?: number
  [k: string]: string | number | boolean | undefined
}

export const supportApi = {
  list: (params: TicketFiltros = {}) =>
    apiRequestWithMeta<Ticket[]>('/support/tickets', { query: params }),
  get: (id: number) => apiRequest<Ticket>(`/support/tickets/${id}`),
  create: (body: {
    subject: string, body: string, category?: string, priority?: string,
    vm_id?: number | null, attachments?: AdjuntoSubida[]
  }) => apiRequest<Ticket>('/support/tickets', { method: 'POST', body }),
  reply: (id: number, body: { body: string, internal_note?: boolean, attachments?: AdjuntoSubida[] }) =>
    apiRequest<{ id: number, status: TicketStatus }>(`/support/tickets/${id}/messages`, { method: 'POST', body }),
  update: (id: number, body: Record<string, unknown>) =>
    apiRequest<Ticket>(`/support/tickets/${id}`, { method: 'PATCH', body }),
  /** Ruta del adjunto. Se baja con `apiBlob`: la URL exige Authorization. */
  attachmentPath: (ticketId: number, attId: number) => `/support/tickets/${ticketId}/attachments/${attId}`
}

/** Estado de la oferta de IP pública dedicada, con lo que hace falta para avisar. */
export interface DedicatedIpSettings {
  operation_mode: OperationMode
  dedicated_ip_enabled: boolean
  /** Desde cuándo está apagada. `null` mientras esté encendida. */
  dedicated_ip_disabled_at: string | null
  assigned_public_ips: number
  /**
   * Las que tienen la IP configurada ADENTRO del huésped (modelo viejo). No
   * entran en la migración automática y necesitan el procedimiento manual.
   */
  legacy_dedicated_ip_vms: number
}

export interface DedicatedIpVmRow {
  vm_id: number
  vm_name: string
  owner_user_id: number
  owner_email: string
  hourly_rate: string
  last_known_state: string
  ip_address: string
  bridge_mode: string | null
}

export interface DedicatedIpMigrationPreview {
  eligible: DedicatedIpVmRow[]
  legacy_blocked: DedicatedIpVmRow[]
  /** `clients` cuenta PERSONAS, no VMs: dos máquinas de un mismo cliente son un aviso. */
  summary: { vms: number, clients: number, legacy_vms: number }
}

export interface DedicatedIpMigrationResult {
  migrated: Array<{ vmId: number, name: string, freedIp: string | null, oldRate: number, newRate: number }>
  skipped: Array<{ vmId: number, name: string | null, skipped: string, error?: string }>
}

export const networkApi = {
  options: () => apiRequest<NetworkOptions>('/network/options'),
  /**
   * El modo de operación. La lectura no pide permiso porque la necesitan
   * pantallas de usuario común (el asistente de alta, el detalle de una VM);
   * el backend recorta la respuesta a `OperationModeInfo` para quien no puede
   * cambiarla.
   */
  mode: {
    get: () => apiRequest<OperationModeSettings>('/network/mode'),
    update: (body: Record<string, unknown>) =>
      apiRequest<OperationModeInfo & { warnings: string[] }>('/network/mode', { method: 'PUT', body }),
    hostInterfaces: () => apiRequest<HostInterface[]>('/network/host-interfaces')
  },
  resync: () => apiRequest<{ synced: boolean }>('/network/resync', { method: 'POST' }),
  // `POST /network/cutover` existe en el backend pero no se expone acá: es una
  // operación de una sola vez, ya ejecutada, y se corre con `curl` según el
  // runbook. Tenerla a un import de distancia de un botón era el riesgo.
  dedicatedIp: {
    get: () => apiRequest<DedicatedIpSettings>('/network/dedicated-ip'),
    toggle: (enabled: boolean) =>
      apiRequest<Record<string, unknown>>('/network/dedicated-ip', { method: 'PUT', body: { enabled } }),
    migrationPreview: () =>
      apiRequest<DedicatedIpMigrationPreview>('/network/dedicated-ip/migration-preview'),
    /**
     * Le saca la IP pública a todas las VMs del modelo nuevo y las deja en NAT.
     * No se deshace: la dirección vuelve al pool y puede tomarla otra cuenta.
     */
    migrate: () =>
      apiRequest<DedicatedIpMigrationResult>('/network/dedicated-ip/migrate', { method: 'POST' })
  }
}

// --- Redes internas (VPC) ---------------------------------------------------

/**
 * Un grupo de máquinas del mismo dueño que se ven entre sí.
 *
 * No tiene subred ni interfaz, a diferencia de una red VPN: no reparte
 * direcciones ni reserva un bloque. Las máquinas siguen donde estaban; lo único
 * que decide esta lista es quién puede iniciar una conexión contra quién. Por
 * eso es gratis y no tiene tarifa.
 */
export interface VpcNetwork {
  id: number
  owner_user_id: number
  name: string
  enabled: boolean
  created_at: string
  /** Solo en el listado. */
  vm_count?: number
  /** Solo en el detalle y en las respuestas de escritura. */
  vms?: VpcNetworkVm[]
}

export interface VpcNetworkVm {
  id: number
  name: string
  private_ip: string | null
}

export const vpcApi = {
  /** Con `vmId`, solo las redes a las que pertenece esa máquina. */
  listNetworks: (vmId?: number) =>
    apiRequest<VpcNetwork[]>(`/vpc/networks${vmId ? `?vm_id=${vmId}` : ''}`),
  getNetwork: (id: number) => apiRequest<VpcNetwork>(`/vpc/networks/${id}`),
  createNetwork: (body: { name: string, vm_ids?: number[] }) =>
    apiRequest<VpcNetwork>('/vpc/networks', { method: 'POST', body }),
  /**
   * `vm_ids` REEMPLAZA la lista entera: `[]` deja la red sin alcance y omitirlo
   * no la toca. Es lo mismo que hace la VPN, y la diferencia importa —mandar
   * `[]` sin querer separa todas las máquinas.
   */
  updateNetwork: (id: number, body: { name?: string, enabled?: boolean, vm_ids?: number[] }) =>
    apiRequest<VpcNetwork>(`/vpc/networks/${id}`, { method: 'PATCH', body }),
  removeNetwork: (id: number) =>
    apiRequest<void>(`/vpc/networks/${id}`, { method: 'DELETE' })
}

// --- Pagos y recarga de saldo ----------------------------------------------

/**
 * Qué se puede comprar y a qué precio.
 *
 * `enabled: false` significa que la compra NO se ofrece, y puede ser por dos
 * motivos distintos: no hay pasarela configurada, o el precio del crédito está
 * en cero. El panel no los distingue porque para el usuario son lo mismo.
 *
 * Ojo con las dos monedas, que no son la misma cosa: `currency` es la etiqueta
 * libre de la unidad interna del panel («$», antes «créditos») y
 * `payment_currency` es la plata de verdad que cobra Mercado Pago.
 */
/**
 * Por qué no se puede comprar por pasarela.
 *
 * `disabled` es una decisión del operador (`topup_mode`), no una falla: no hay
 * nada que reportar ni que esperar. Los otros dos son configuración que falta.
 */
export type GatewayReason = 'disabled' | 'not_configured' | 'no_price'
/** `no_channel`: no hay ni ticket ni correo por donde pedirla. */
/** `gateway_available`: la pasarela funciona, así que el manual no se ofrece. */
export type ManualReason = 'gateway_available' | 'no_channel'
export type ManualChannel = 'ticket' | 'email'

export interface PaymentMethods {
  gateway: { available: boolean, reason: GatewayReason | null, provider: 'mercadopago' }
  manual: {
    available: boolean
    reason: ManualReason | null
    /** Vacío cuando el camino manual no se ofrece. */
    channels: ManualChannel[]
    /** Lo que escribió el operador; en `null` va un texto genérico. */
    instructions: string | null
    support_email: string | null
  }
  /**
   * Se devuelve TAMBIÉN con la pasarela apagada: la tarjeta manual lo usa para
   * decir «N créditos son $X» y que el pedido llegue con un número adentro.
   */
  credit_price: number
  payment_currency: string
  currency: string
  currency_position: 'prefix' | 'suffix'
  /** 0 = sin mínimo / sin máximo. */
  min_credits: number
  max_credits: number
  /** @deprecated Alias de `gateway.available` para el bundle viejo. Se saca en la próxima. */
  enabled: boolean
}

export interface Payment {
  id: number
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'refunded' | 'expired'
  provider: string
  credits: number
  amount: number
  currency: string
  credit_price: number
  paid_at: string | null
  created_at: string
  /** Solo con `payments.read.all`. */
  external_id?: string | null
  user_id?: number
}

export const paymentsApi = {
  methods: () => apiRequest<PaymentMethods>('/payments/methods'),
  /** Devuelve `init_point`: la URL de Mercado Pago a la que hay que mandar al usuario. */
  create: (credits: number) =>
    apiRequest<Payment & { init_point: string }>('/payments', { method: 'POST', body: { credits } }),
  list: (params?: { page?: number, limit?: number }) =>
    apiRequestWithMeta<Payment[]>('/payments', { query: params }),
  /**
   * Además de leer, RECONCILIA: si la fila sigue pendiente, el backend le
   * pregunta a Mercado Pago por el estado real. Es lo que rescata un pago cuyo
   * aviso se perdió, y por eso la pantalla de resultado consulta esto.
   */
  get: (id: number) => apiRequest<Payment>(`/payments/${id}`),
  /**
   * La URL para volver al checkout que quedó a medias. Es el camino de vuelta de
   * quien tocó «atrás» en Mercado Pago por error.
   *
   * No cambia nada del pago: el backend le pregunta a la pasarela por la
   * preferencia y devuelve a dónde ir. Falla con 409 si ya no está pendiente o
   * si el checkout venció, y ahí lo que corresponde es una recarga nueva.
   */
  retry: (id: number) =>
    apiRequest<{ init_point: string }>(`/payments/${id}/reintentar`, { method: 'POST' })
}

/** Un ISO de la biblioteca del host, listo para montar. */
export interface HostIso {
  filename: string
  size_bytes: number
  modified_at: string
}

export interface HostIsoLibrary {
  isos: HostIso[]
  /**
   * El ISO de drivers virtio que el panel le monta como segunda unidad a las VMs
   * vacías. En `null` no hay ninguno en el servidor, y entonces un instalador de
   * Windows no va a ver el disco (que es virtio).
   *
   * Lo resuelve el servidor —«el `virtio-win*` de nombre más alto»— para que la
   * regla no viva en dos lados.
   */
  drivers_iso: { filename: string, path: string } | null
  /** Dónde hay que dejar los archivos para que aparezcan acá. */
  isos_path: string
}

export const hostApi = {
  capacity: () => apiRequest<HostCapacity>('/host/capacity'),
  setLimits: (body: Partial<CapacityLimits>) =>
    apiRequest<Required<HostCapacity>>('/host/capacity', { method: 'PUT', body }),
  /** Lo que haya en el directorio de ISOs del host. Se deja por scp y aparece solo. */
  isos: () => apiRequest<HostIsoLibrary>('/host/isos')
}

// --- VPN WireGuard ----------------------------------------------------------

export interface VpnNetwork {
  id: number
  owner_user_id: number
  name: string
  subnet_cidr: string
  interface: string
  /** Voluntad del dueño: el botón "deshabilitar" de la pantalla. */
  enabled: boolean
  /**
   * Suspensión del SERVICIO, decidida por el sistema. Va aparte de `enabled` a
   * propósito: si compartieran campo, reanudar por saldo prendería redes que el
   * usuario había apagado a propósito.
   */
  admin_suspended: boolean
  /** `Sin créditos` o `Sin máquinas privadas activas`. Se arreglan distinto. */
  suspend_reason: string | null
  /** Tarifa congelada al crear la red. Cambiar el precio no altera las que existen. */
  hourly_rate: number
  billing_exempt: boolean
  created_at: string
  /** Solo en el listado. */
  peer_count?: number
  /** Cuántas máquinas tiene autorizadas. Solo en el listado. */
  vm_count?: number
  /** Cuántos integrantes entran en la subred de la red. */
  capacity?: number
  /** Las máquinas que la red alcanza. Solo en el detalle y tras crear/editar. */
  vms?: VpnNetworkVm[]
}

/** Una máquina autorizada, con lo justo para listarla. */
export interface VpnNetworkVm {
  id: number
  name: string
  private_ip: string | null
  ip_address: string | null
}

export interface VpnPeer {
  id: number
  vpn_network_id: number
  label: string
  address: string
  public_key: string
  enabled: boolean
  /**
   * Epoch UNIX **en segundos**, tal como lo devuelve el kernel, o `null` si el
   * integrante nunca se conectó.
   *
   * Llega crudo a propósito y se compara contra `Date.now()` del navegador, que
   * es un reloj comparable. La otra opción —restar contra una fecha que viene de
   * MariaDB— da tres horas de más en este host y no falla: solo miente.
   */
  last_handshake: number | null
  endpoint: string | null
  rx_bytes: number
  tx_bytes: number
  /** El kernel lo tiene cargado ahora mismo. */
  in_kernel: boolean
  created_at: string
}

/** Lo que devuelve el alta de un integrante: sus credenciales, una sola llamada. */
export interface VpnPeerCreated extends VpnPeer {
  config: string
  config_filename: string
  /** PNG en data: URI. */
  qr: string
  allowed_ips: string[]
}

export interface VpnPeerCredentials {
  qr: string
  config: string
  config_filename: string
  allowed_ips: string[]
}

export const vpnApi = {
  listNetworks: () => apiRequest<VpnNetwork[]>('/vpn/networks'),
  getNetwork: (id: number) => apiRequest<VpnNetwork>(`/vpn/networks/${id}`),
  createNetwork: (name: string, vm_ids: number[] = []) =>
    apiRequest<VpnNetwork>('/vpn/networks', { method: 'POST', body: { name, vm_ids } }),
  /**
   * `vm_ids` REEMPLAZA la lista entera, no agrega: mandar `[]` deja la red sin
   * alcance. Omitirlo no la toca.
   */
  updateNetwork: (id: number, body: { name?: string, enabled?: boolean, vm_ids?: number[] }) =>
    apiRequest<VpnNetwork>(`/vpn/networks/${id}`, { method: 'PATCH', body }),
  removeNetwork: (id: number) =>
    apiRequest(`/vpn/networks/${id}`, { method: 'DELETE' }),

  listPeers: (networkId: number) =>
    apiRequestWithMeta<VpnPeer[]>(`/vpn/networks/${networkId}/peers`),
  createPeer: (networkId: number, label: string) =>
    apiRequest<VpnPeerCreated>(`/vpn/networks/${networkId}/peers`, { method: 'POST', body: { label } }),
  updatePeer: (id: number, body: { label?: string, enabled?: boolean }) =>
    apiRequest<VpnPeer>(`/vpn/peers/${id}`, { method: 'PATCH', body }),
  removePeer: (id: number) =>
    apiRequest(`/vpn/peers/${id}`, { method: 'DELETE' }),

  /** Vuelve a armar las credenciales: el .conf y el QR no se guardan, se generan. */
  credentials: (id: number) => apiRequest<VpnPeerCredentials>(`/vpn/peers/${id}/qr`),
  /**
   * Descarga el `.conf`. Va por `apiDownload` y no por un `<a href>` porque la
   * API exige el header Authorization, que un enlace del navegador no manda: el
   * archivo bajaría con el JSON del 401 adentro.
   */
  downloadConfig: (id: number, filename: string) =>
    apiDownload(`/vpn/peers/${id}/config`, filename)
}

// --- Presupuestos ----------------------------------------------------------

/**
 * Las unidades de tiempo que el panel sabe cotizar.
 *
 * Alias de `Periodo`, que sale de la TABLA de conversión y no de una lista
 * escrita a mano: acá había una segunda declaración con las mismas cinco
 * cadenas, y una lista que se copia es una lista que se separa —el día que se
 * agregue «semana», el presupuestador la aceptaría y el resto del panel no
 * sabría convertirla—.
 */
export type QuotePeriodo = Periodo

/** Un concepto cotizable, según lo declara el registro del backend. */
export interface QuoteKind {
  kind: string
  title_key: string
  icon: string
  relations: { entrantes: string[], salientes: string[] }
  allowed: boolean
  restricted_permissions: string[]
  /** Si este usuario puede pedir la variante fuera del catálogo (a medida). */
  custom_allowed: boolean
}

export interface QuoteCatalog {
  kinds: QuoteKind[]
  periods: QuotePeriodo[]
  plans: Array<Pick<Plan, 'id' | 'name' | 'description' | 'vcpus' | 'memory_mb' | 'disk_gb' | 'price_per_hour' | 'effective_public_ip_price_per_hour'>>
  settings: Pick<BillingSettings,
    'currency' | 'currency_position' | 'price_per_vcpu_hour' | 'price_per_gb_ram_hour' |
    'price_per_gb_disk_hour' | 'price_per_public_ip_hour' | 'price_per_vpn_network_hour'>
}

/** Un ítem tal como lo manda el simulador. `config` es del concepto. */
export interface QuoteItemInput {
  ref: string
  kind: string
  label?: string
  quantity?: number
  config: Record<string, unknown>
}

export interface QuoteLinkInput {
  source_ref: string
  target_ref: string
  relation: string
}

export interface QuotePayload {
  title?: string
  notes?: string
  period_unit: QuotePeriodo
  period_count: number
  items: QuoteItemInput[]
  links: QuoteLinkInput[]
}

/** Una etiqueta traducible: la clave y sus variables, nunca el texto ya armado. */
export interface QuoteRotulo {
  titleKey: string
  subtitleKey: string
  vars: Record<string, string | number>
}

export interface QuoteProblema {
  key: string
  vars?: Record<string, string | number>
  ref?: string
}

export interface QuoteReportItem {
  ref: string
  kind: string
  label: string
  quantity: number
  unit_hourly: number
  hourly: number
  period_total: number
  describe: QuoteRotulo | null
  lines: Array<{ key: string, labelKey: string, vars: Record<string, string | number>, hourly: number, period_total: number }>
  links: {
    in: Array<{ relation: string, ref: string, label: string }>
    out: Array<{ relation: string, ref: string, label: string }>
  }
  problems: QuoteProblema[]
}

export interface QuoteReport {
  period: { unit: QuotePeriodo, count: number, hours: number }
  items: QuoteReportItem[]
  totals: {
    hourly: number
    period_total: number
    equivalencias: Record<QuotePeriodo, number>
  }
  credits: {
    /** Vigente, no congelada: renombrar la etiqueta no re-denomina nada. */
    currency: string
    currency_position: 'prefix' | 'suffix'
    balance: number
    suspend_below: number
    usable: number
    required: number
    required_with_current_burn: number
    hourly_burn_actual: number
    covered_hours: number | null
  }
  problems: QuoteProblema[]
  warnings: QuoteProblema[]
  valid: boolean
}

/** La fila del listado. Deliberadamente flaca: sin ítems ni informe. */
export interface QuoteRow {
  id: number
  number: string
  owner_user_id: number
  owner_email: string | null
  owner_name: string | null
  title: string | null
  period_unit: QuotePeriodo
  period_count: number
  currency: string
  currency_position: 'prefix' | 'suffix'
  hourly_total: number
  period_total: number
  required_credits: number
  created_at: string
}

export interface Quote extends Omit<QuoteRow, 'owner_email' | 'owner_name'> {
  notes: string | null
  period_hours: number
  updated_at: string
  /** El payload original, listo para volver a postearlo: así se duplica. */
  payload: QuotePayload
  report: QuoteReport
}

export const quotesApi = {
  catalog: () => apiRequest<QuoteCatalog>('/quotes/catalog'),
  /** Cotiza sin guardar. Devuelve 200 aunque haya problemas: van en `problems`. */
  preview: (body: QuotePayload) => apiRequest<QuoteReport>('/quotes/preview', { method: 'POST', body }),
  create: (body: QuotePayload) => apiRequest<Quote>('/quotes', { method: 'POST', body }),
  /** `q` para buscar (sólo tiene efecto con `quotes.read.all`), más paginación. */
  list: (params: { q?: string, user_id?: number, page?: number, limit?: number } = {}) =>
    apiRequestWithMeta<QuoteRow[]>('/quotes', { query: params }),
  get: (id: number) => apiRequest<Quote>(`/quotes/${id}`),
  update: (id: number, body: { title?: string, notes?: string | null }) =>
    apiRequest<Quote>(`/quotes/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => apiRequest(`/quotes/${id}`, { method: 'DELETE' }),
  /** Por `apiDownload` y no por un `<a href>`: la API exige Authorization. */
  downloadPdf: (id: number, numero: string) => apiDownload(`/quotes/${id}/pdf`, `presupuesto-${numero}.pdf`)
}
