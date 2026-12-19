// Common result contract. Record values and source geometry can vary by mark type.
export function pointExtractionResult(result, method, calibration) {
  return {
    schema_version: 1,
    coordinate_system: 'cartesian',
    method,
    quality: result.quality,
    warnings: [...result.warnings],
    calibration,
    records: result.series.flatMap(series => series.points.map(point => ({
      series: series.name,
      values: { x: point.x, y: point.y },
      source_geometry: { type: 'point', coordinates: [...point.pixel] },
      quality: 'unassessed',
    }))),
  };
}
