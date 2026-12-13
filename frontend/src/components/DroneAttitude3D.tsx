import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { Compass, RotateCcw, ArrowUpDown, Box, Eye } from "lucide-react";
import { useTelemetry } from "../context/useTelemetry";
import type { FlightSample, TelemetryPacket } from "../../../shared/types";

type OrbitControlsImpl = ComponentRef<typeof OrbitControls>;

// Poziom ziemi: y = 0.0 m (1 jednostka w Three.js = 1.0 metr w rzeczywistości)
const GROUND_Y = 0;
// Rozmiar gabarytowy drona: 0.50 m = 50 cm
const DRONE_BOUNDS_M = 0.5;
// Odległość od spodu płóz drona do środka jego układu współrzędnych
const LANDING_GEAR_OFFSET_M = 0.045;
const MAX_CONTINUOUS_GAP_MS = 250;

function buildTrail(samples?: FlightSample[]) {
  const bounds = new THREE.Box3();
  const segments: THREE.Vector3[][] = [];
  let segment: THREE.Vector3[] | undefined;
  let previousMs: number | undefined;

  for (const sample of samples ?? []) {
    if (!sample.position) {
      segment = undefined;
      continue;
    }

    const { eastM, northM } = sample.position;
    const point = new THREE.Vector3(eastM, Math.max(0, sample.altitude) + LANDING_GEAR_OFFSET_M, -northM);
    const gap = previousMs !== undefined && sample.elapsedMs - previousMs > MAX_CONTINUOUS_GAP_MS;
    if (!segment || gap) {
      segment = [];
      segments.push(segment);
    }
    segment.push(point);
    bounds.expandByPoint(point);
    bounds.expandByPoint(new THREE.Vector3(eastM, GROUND_Y, -northM));
    previousMs = sample.elapsedMs;
  }

  if (bounds.isEmpty()) return undefined;
  const { center, radius } = bounds.getBoundingSphere(new THREE.Sphere());
  const scale = Math.max(2, radius);
  return {
    segments: segments.filter((part) => part.length > 1),
    center,
    radius: scale,
    cameraPosition: center.clone().add(new THREE.Vector3(scale * 0.9, scale * 1.65, scale * 2.45)),
  };
}

/**
 * Interpolacja kątowa po najkrótszym łuku okręgu.
 * Zapobiega gwałtownemu obrotowi o 360 stopni przy przejściu 359° -> 0°.
 */
function lerpAngleRad(current: number, target: number, t: number): number {
  const delta = Math.atan2(
    Math.sin(target - current),
    Math.cos(target - current)
  );
  return current + delta * t;
}

interface QuadcopterModelProps {
  targetTelemetry: React.MutableRefObject<TelemetryPacket | null>;
  lockYaw: boolean;
  enableAltitude3D: boolean;
  showBoundingBox: boolean;
  cameraFollowDrone: boolean;
  trailCenter?: THREE.Vector3;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}

function QuadcopterModel({
  targetTelemetry,
  lockYaw,
  enableAltitude3D,
  showBoundingBox,
  cameraFollowDrone,
  trailCenter,
  controlsRef,
}: QuadcopterModelProps) {
  const droneGroupRef = useRef<THREE.Group>(null);
  const propRefs = useRef<(THREE.Mesh | null)[]>([]);
  const altitudeStemRef = useRef<THREE.Mesh>(null);
  const groundRingRef = useRef<THREE.Mesh>(null);
  const rulerRef = useRef<THREE.Group>(null);
  const offsetRef = useRef(new THREE.Vector3());
  const targetRef = useRef(new THREE.Vector3());

  useFrame((state, delta) => {
    if (!droneGroupRef.current) return;

    const packet = targetTelemetry.current;
    const rollDeg = packet ? packet.roll : 0;
    const pitchDeg = packet ? packet.pitch : 0;
    const yawDeg = packet && !lockYaw ? packet.yaw : 0;
    const altitudeMeters = packet ? Math.max(0, packet.altitude) : 0;
    const isArmed = packet ? packet.isArmed : false;

    const smoothing = Math.min(1, delta * 12);

    // 1. Rzeczywista wysokość 1:1 w metrach (np. 21 m = 21.0 jednostek nad ziemią, czyli 42 długości drona 50 cm)
    const targetY = enableAltitude3D
      ? GROUND_Y + LANDING_GEAR_OFFSET_M + altitudeMeters
      : GROUND_Y + LANDING_GEAR_OFFSET_M;

    const target = targetRef.current.set(packet?.position?.eastM ?? 0, targetY, -(packet?.position?.northM ?? 0));
    const current = droneGroupRef.current.position.lerp(target, smoothing);
    const positionAvailable = !trailCenter || packet?.position !== undefined;
    droneGroupRef.current.visible = positionAvailable;
    const heightAboveGround = Math.max(0.005, current.y - GROUND_Y);

    // 2. Aktualizacja pionowej kolumny wysokości (od ziemi y=0 do spodu drona)
    if (altitudeStemRef.current) {
      altitudeStemRef.current.visible = positionAvailable;
      altitudeStemRef.current.position.set(current.x, GROUND_Y + heightAboveGround / 2, current.z);
      altitudeStemRef.current.scale.set(1, heightAboveGround, 1);
    }

    // Pierścień rzutowania na ziemi (średnica 50 cm = obrys drona)
    if (groundRingRef.current) {
      groundRingRef.current.visible = positionAvailable;
      groundRingRef.current.position.set(current.x, GROUND_Y + 0.003, current.z);
    }
    if (rulerRef.current) {
      rulerRef.current.visible = positionAvailable;
      rulerRef.current.position.set(current.x - 0.32, GROUND_Y, current.z);
    }

    // 3. Płynne prowadzenie kamery za wznoszącym się dronem w skali 1:1
    const controls = controlsRef.current;
    if (controls) {
      const offset = offsetRef.current.copy(controls.target).negate();
      if (cameraFollowDrone && positionAvailable) controls.target.lerp(current, smoothing);
      else if (trailCenter) controls.target.lerp(trailCenter, smoothing);
      else controls.target.lerp(target.set(current.x, Math.max(0.5, current.y * 0.5), current.z), smoothing);
      state.camera.position.add(offset.add(controls.target));
      controls.update();
    }

    // 4. Orientacja kątowa z interpolacją po najkrótszym łuku (brak obrotu przy 350° -> 0°)
    droneGroupRef.current.rotation.order = "YXZ";

    const targetPitch = THREE.MathUtils.degToRad(pitchDeg);
    const targetYaw = -THREE.MathUtils.degToRad(yawDeg);
    const targetRoll = -THREE.MathUtils.degToRad(rollDeg);

    droneGroupRef.current.rotation.x = lerpAngleRad(
      droneGroupRef.current.rotation.x,
      targetPitch,
      smoothing
    );
    droneGroupRef.current.rotation.y = lerpAngleRad(
      droneGroupRef.current.rotation.y,
      targetYaw,
      smoothing
    );
    droneGroupRef.current.rotation.z = lerpAngleRad(
      droneGroupRef.current.rotation.z,
      targetRoll,
      smoothing
    );

    // 5. Obrót śmigieł
    if (isArmed) {
      propRefs.current.forEach((prop, idx) => {
        if (prop) {
          const direction = idx % 2 === 0 ? 1 : -1;
          prop.rotation.y += delta * 38 * direction;
        }
      });
    }
  });

  // Ramiona w układzie X dopasowane do gabarytu 50 cm x 50 cm (0.50 m x 0.50 m)
  const armLength = 0.21;
  const armAngles = [
    { angle: Math.PI / 4, isFront: true },
    { angle: (3 * Math.PI) / 4, isFront: false },
    { angle: -(3 * Math.PI) / 4, isFront: false },
    { angle: -Math.PI / 4, isFront: true },
  ];

  // Znaczniki miarki wysokości w metrach (od 1 m do 35 m co 1 metr)
  const rulerTicks = Array.from({ length: 35 }, (_, i) => i + 1);

  return (
    <>
      {/* Pionowa linia wysokości AGL od ziemi (0 m) do drona */}
      <mesh ref={altitudeStemRef} position={[0, GROUND_Y, 0]}>
        <cylinderGeometry args={[0.005, 0.005, 1, 8]} />
        <meshBasicMaterial color="#38bdf8" transparent opacity={0.6} />
      </mesh>

      {/* Miarka metryczna 3D wzdłuż osi wznoszenia (podziałka co 1 m, szersza co 5 m) */}
      <group ref={rulerRef} position={[-0.32, GROUND_Y, 0]}>
        {rulerTicks.map((meter) => {
          const isMajor = meter % 5 === 0;
          return (
            <group key={meter} position={[0, meter, 0]}>
              <mesh position={[isMajor ? 0.04 : 0.02, 0, 0]}>
                <boxGeometry
                  args={[isMajor ? 0.14 : 0.07, isMajor ? 0.01 : 0.005, 0.005]}
                />
                <meshBasicMaterial
                  color={isMajor ? "#38bdf8" : "#52525b"}
                  transparent
                  opacity={isMajor ? 0.9 : 0.5}
                />
              </mesh>
              {/* Pierścień pomocniczy co 5 metrów wysokości */}
              {isMajor && (
                <mesh
                  rotation={[-Math.PI / 2, 0, 0]}
                  position={[0.32, 0, 0]}
                >
                  <ringGeometry args={[0.24, 0.25, 32]} />
                  <meshBasicMaterial
                    color="#38bdf8"
                    transparent
                    opacity={0.2}
                    side={THREE.DoubleSide}
                  />
                </mesh>
              )}
            </group>
          );
        })}
      </group>

      {/* Pierścień rzutowania 50 cm (promień 0.25 m) na płycie lądowiska (y = 0 m) */}
      <mesh
        ref={groundRingRef}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, GROUND_Y + 0.003, 0]}
      >
        <ringGeometry args={[0.22, 0.25, 48]} />
        <meshBasicMaterial
          color="#38bdf8"
          transparent
          opacity={0.55}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Model drona w skali rzeczywistej 1:1 (mieści się w sześcianie 0.5m x 0.5m x 0.5m) */}
      <group ref={droneGroupRef}>
        {trailCenter && !cameraFollowDrone && (
          <mesh position={[0, 0.28, 0]} renderOrder={1}>
            <sphereGeometry args={[0.16, 12, 8]} />
            <meshBasicMaterial color="#38bdf8" depthTest={false} />
          </mesh>
        )}
        {showBoundingBox && (
          <mesh position={[0, 0, 0]}>
            <boxGeometry args={[DRONE_BOUNDS_M, DRONE_BOUNDS_M, DRONE_BOUNDS_M]} />
            <meshBasicMaterial
              color="#fbbf24"
              wireframe
              transparent
              opacity={0.35}
            />
          </mesh>
        )}

        {/* Korpus centralny (14 cm x 4 cm x 20 cm) */}
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={[0.14, 0.04, 0.2]} />
          <meshStandardMaterial color="#27272a" metalness={0.6} roughness={0.3} />
        </mesh>

        {/* Pakiet LiPo 4S (9 cm x 3.5 cm x 13 cm) */}
        <mesh position={[0, 0.035, 0.01]}>
          <boxGeometry args={[0.09, 0.035, 0.13]} />
          <meshStandardMaterial color="#f59e0b" metalness={0.2} roughness={0.4} />
        </mesh>

        {/* Podwozie / płozy */}
        <mesh position={[0.06, -0.03, 0]}>
          <boxGeometry args={[0.01, 0.03, 0.16]} />
          <meshStandardMaterial color="#3f3f46" />
        </mesh>
        <mesh position={[-0.06, -0.03, 0]}>
          <boxGeometry args={[0.01, 0.03, 0.16]} />
          <meshStandardMaterial color="#3f3f46" />
        </mesh>

        {/* Obiektyw kamery FPV z przodu (-Z) */}
        <mesh position={[0, 0.005, -0.105]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.02, 0.02, 0.025, 20]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#0284c7"
            emissiveIntensity={0.6}
          />
        </mesh>

        {/* Strzałka kierunkowa przodu (-Z) */}
        <mesh position={[0, 0.005, -0.19]} rotation={[-Math.PI / 2, 0, 0]}>
          <coneGeometry args={[0.022, 0.065, 16]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#38bdf8"
            emissiveIntensity={0.4}
          />
        </mesh>

        {/* 4 Ramiona, silniki BLDC i śmigła (całkowita rozpiętość = 0.50 m = 50 cm) */}
        {armAngles.map((arm, idx) => {
          const x = Math.sin(arm.angle) * armLength;
          const z = -Math.cos(arm.angle) * armLength;
          const accentColor = arm.isFront ? "#38bdf8" : "#818cf8";

          return (
            <group key={idx}>
              <mesh
                position={[x / 2, -0.004, z / 2]}
                rotation={[0, -arm.angle, 0]}
              >
                <boxGeometry args={[0.022, 0.014, armLength]} />
                <meshStandardMaterial
                  color="#3f3f46"
                  metalness={0.5}
                  roughness={0.4}
                />
              </mesh>

              <mesh position={[x, 0.012, z]}>
                <cylinderGeometry args={[0.03, 0.03, 0.028, 24]} />
                <meshStandardMaterial
                  color="#18181b"
                  metalness={0.8}
                  roughness={0.2}
                />
              </mesh>

              <mesh position={[x, -0.006, z]}>
                <cylinderGeometry args={[0.033, 0.033, 0.006, 24]} />
                <meshStandardMaterial
                  color={accentColor}
                  emissive={accentColor}
                  emissiveIntensity={0.85}
                />
              </mesh>

              <mesh
                ref={(el) => {
                  propRefs.current[idx] = el;
                }}
                position={[x, 0.03, z]}
              >
                <boxGeometry args={[0.2, 0.003, 0.02]} />
                <meshStandardMaterial
                  color={arm.isFront ? "#38bdf8" : "#a1a1aa"}
                  transparent
                  opacity={0.78}
                />
              </mesh>
            </group>
          );
        })}
      </group>
    </>
  );
}

interface DroneAttitude3DProps {
  compact?: boolean;
  overridePacket?: TelemetryPacket | null;
  trackSamples?: FlightSample[];
}

export default function DroneAttitude3D({
  compact = false,
  overridePacket,
  trackSamples,
}: DroneAttitude3DProps) {
  const { getHistory, subscribeChart, displayTelemetry } = useTelemetry();
  const latestPacketRef = useRef<TelemetryPacket | null>(null);
  const [lockYaw, setLockYaw] = useState(false);
  const [enableAltitude3D, setEnableAltitude3D] = useState(true);
  const [showBoundingBox, setShowBoundingBox] = useState(false);
  const trail = useMemo(() => buildTrail(trackSamples), [trackSamples]);
  const [cameraFollowDrone, setCameraFollowDrone] = useState(!trail);
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const camera = useMemo(() => ({
    position: trail?.cameraPosition ?? new THREE.Vector3(0, 0.55, 1.15),
    fov: 42,
    near: 0.05,
    far: Math.max(250, (trail?.radius ?? 0) * 8),
  }), [trail]);

  const isReplayMode = overridePacket !== undefined;

  useEffect(() => {
    if (isReplayMode) return;

    latestPacketRef.current = getHistory().at(-1) ?? null;

    const unsubscribe = subscribeChart((updatedHistory) => {
      latestPacketRef.current = updatedHistory.at(-1) ?? null;
    });

    return () => unsubscribe();
  }, [isReplayMode, getHistory, subscribeChart]);

  useEffect(() => {
    if (isReplayMode) {
      latestPacketRef.current = overridePacket ?? null;
    }
  }, [isReplayMode, overridePacket]);

  const hudPacket = isReplayMode ? overridePacket : displayTelemetry;
  const gridSize = trail ? Math.max(24, Math.ceil(trail.radius * 2.5)) : hudPacket?.position ? 30 : 10;

  function placeCamera(follow: boolean): void {
    setCameraFollowDrone(follow);
    const controls = controlsRef.current;
    if (!controls) return;

    const packet = latestPacketRef.current;
    const x = packet?.position?.eastM ?? 0;
    const z = -(packet?.position?.northM ?? 0);
    const alt = enableAltitude3D ? Math.max(0, packet?.altitude ?? 0) : 0;
    if (!follow && trail) {
      controls.target.copy(trail.center);
      controls.object.position.copy(trail.cameraPosition);
    } else if (follow) {
      controls.target.set(x, alt + LANDING_GEAR_OFFSET_M, z);
      controls.object.position.set(x, alt + 0.55, z + 1.15);
    } else {
      controls.target.set(x, Math.max(0.5, alt * 0.5), z);
      controls.object.position.set(x, Math.max(1.5, alt * 0.5), z + Math.max(4, alt * 1.35));
    }
    controls.update();
  }

  return (
    <div className="relative w-full rounded-xl bg-zinc-900 border border-zinc-800 overflow-hidden flex flex-col">
      {/* Pasek narzędziowy 3D */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-zinc-800 bg-zinc-950/40">
        <div className="flex items-center gap-2">
          <Compass className="w-4 h-4 text-indigo-400" />
          <span className="text-xs sm:text-sm font-semibold text-zinc-200">
            {isReplayMode
              ? "Rekonstrukcja 3D (Skala rzeczywista 1:1 — Dron 50 cm)"
              : "Wizualizacja 3D na żywo (Skala rzeczywista 1:1 — Dron 50 cm)"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => placeCamera(!cameraFollowDrone)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              !cameraFollowDrone
                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                : "bg-zinc-800 text-zinc-300 border-zinc-700 hover:text-zinc-100"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            {cameraFollowDrone ? "Kamera: Śledź drona" : trail ? "Kamera: Cała trasa" : "Kamera: Cała kolumna"}
          </button>

          <button
            type="button"
            onClick={() => setShowBoundingBox((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              showBoundingBox
                ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:text-zinc-200"
            }`}
          >
            <Box className="w-3.5 h-3.5" />
            Obrys 50cm
          </button>

          <button
            type="button"
            onClick={() => setEnableAltitude3D((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              enableAltitude3D
                ? "bg-sky-500/20 text-sky-300 border-sky-500/40"
                : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:text-zinc-200"
            }`}
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            {enableAltitude3D ? "Wysokość 1:1: Wł." : "Wysokość 1:1: Wył."}
          </button>

          <button
            type="button"
            onClick={() => setLockYaw((prev) => !prev)}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              lockYaw
                ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
                : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:text-zinc-200"
            }`}
          >
            {lockYaw ? "Yaw: Zablokowany" : "Yaw: Swobodny"}
          </button>

          <button
            type="button"
            onClick={() => placeCamera(!trail)}
            title="Resetuj widok kamery"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium border border-zinc-700 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </button>
        </div>
      </div>

      {/* Scena Three.js (1 jednostka = 1 metr, far = 200 m dla pełnego widoku wysokości) */}
      <div className={`relative w-full ${compact ? "h-64 sm:h-72" : "h-72 sm:h-96"}`}>
        <Canvas
          camera={camera}
          gl={{ antialias: true }}
        >
          <color attach="background" args={["#09090b"]} />
          <ambientLight intensity={0.75} />
          <directionalLight position={[5, 30, 10]} intensity={1.2} />
          <directionalLight position={[-5, -10, -5]} intensity={0.3} />

          <gridHelper
            args={[gridSize, gridSize === 10 ? 40 : Math.min(gridSize, 60), "#27272a", "#18181b"]}
            position={[trail?.center.x ?? 0, GROUND_Y, trail?.center.z ?? 0]}
          />

          {trail && (
            <group position={[0, enableAltitude3D ? 0 : 0.025, 0]} scale={[1, enableAltitude3D ? 1 : 0.001, 1]}>
              {trail.segments.map((points, index) => (
                <Line key={index} points={points} color="#fbbf24" lineWidth={2} transparent opacity={0.75} />
              ))}
            </group>
          )}

          {/* Okrąg lądowiska o średnicy 1.0 m na poziomie ziemi (y = 0 m) */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, GROUND_Y + 0.001, 0]}>
            <ringGeometry args={[0.48, 0.5, 64]} />
            <meshBasicMaterial color="#3f3f46" side={THREE.DoubleSide} />
          </mesh>

          <QuadcopterModel
            targetTelemetry={latestPacketRef}
            lockYaw={lockYaw}
            enableAltitude3D={enableAltitude3D}
            showBoundingBox={showBoundingBox}
            cameraFollowDrone={cameraFollowDrone}
            trailCenter={trail?.center}
            controlsRef={controlsRef}
          />

          <OrbitControls
            ref={controlsRef}
            target={trail?.center}
            enablePan={false}
            minDistance={0.45}
            maxDistance={Math.max(60, (trail?.radius ?? 0) * 5)}
          />
        </Canvas>

        {/* Dolny pasek HUD */}
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3 px-3 py-1.5 rounded-lg bg-zinc-950/85 border border-zinc-800 backdrop-blur-sm text-xs tabular-nums">
            <span>
              <strong className="text-sky-400">Alt (1:1):</strong>{" "}
              {hudPacket
                ? `${hudPacket.altitude.toFixed(2)} m (${(
                    hudPacket.altitude / DRONE_BOUNDS_M
                  ).toFixed(1)}x dron)`
                : "--"}
            </span>
            <span className="text-zinc-700">|</span>
            <span>
              <strong className="text-indigo-400">Roll:</strong>{" "}
              {hudPacket ? `${hudPacket.roll.toFixed(1)}°` : "--"}
            </span>
            <span className="text-zinc-700">|</span>
            <span>
              <strong className="text-purple-400">Pitch:</strong>{" "}
              {hudPacket ? `${hudPacket.pitch.toFixed(1)}°` : "--"}
            </span>
            <span className="text-zinc-700">|</span>
            <span>
              <strong className="text-emerald-400">Yaw:</strong>{" "}
              {hudPacket ? `${hudPacket.yaw.toFixed(0)}°` : "--"}
            </span>
            {hudPacket?.position && (
              <span>
                <strong className="text-amber-400">Wschód / północ:</strong>{" "}
                {hudPacket.position.eastM.toFixed(1)} / {hudPacket.position.northM.toFixed(1)} m
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 px-3 py-1.5 rounded-lg bg-zinc-950/85 border border-zinc-800 backdrop-blur-sm text-[11px] text-zinc-400">
            <span>Podziałka: co 1 m (pierścień co 5 m)</span>
            <span className="text-zinc-700">|</span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-sky-400" />
              Przód
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-indigo-400" />
              Tył
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
