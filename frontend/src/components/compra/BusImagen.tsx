import { useState } from "react";
import { fotoTarjetaBus } from "../../features/compra/fotos";
import { Icono } from "./Icono";

interface BusImagenProps {
  /** Foto del bus (bus_fotos). Sin foto propia se muestra la imagen ilustrativa del servicio. */
  src?: string | null;
  pisos?: number;
  alt: string;
  className?: string;
}

export function BusImagen({ src, pisos, alt, className = "" }: BusImagenProps) {
  const [cargada, setCargada] = useState(false);
  const [fallo, setFallo] = useState(false);
  const imagen = src || (pisos ? fotoTarjetaBus(pisos) : null);

  if (imagen && !fallo) {
    return (
      <div className={`relative overflow-hidden bg-slate-100 ${className}`}>
        <img
          src={imagen}
          alt={alt}
          loading="lazy"
          decoding="async"
          fetchPriority="low"
          onLoad={() => setCargada(true)}
          onError={() => setFallo(true)}
          className={`h-full w-full object-cover transition-opacity duration-200 ${
            cargada ? "opacity-100" : "opacity-0"
          }`}
        />
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label={alt}
      className={`flex items-center justify-center bg-linear-to-br from-green-700 via-slate-800 to-red-700 text-white ${className}`}
    >
      <Icono
        nombre="bus"
        className="h-1/2 max-h-16 w-1/2 max-w-16 opacity-90"
      />
    </div>
  );
}
