/// Strict JSON decoding helpers for generated API contract DTOs (`generated/contracts.g.dart`).
///
/// Required money and contract fields fail loudly with [ApiContractException] instead of silently defaulting to zero,
/// so a renamed or missing server field surfaces immediately in tests and diagnostics rather than showing zero money.
library;

/// Thrown when a server payload does not match the declared contract shape.
///
/// Implements [FormatException] so callers and tests catching format errors handle it uniformly. Never stores raw
/// user values, only type and field names (golden rule 10).
final class ApiContractException implements FormatException {
  const ApiContractException({
    required this.typeName,
    required this.field,
    required this.expected,
    required this.actual,
  });

  final String typeName;
  final String field;
  final String expected;
  final String actual;

  @override
  String get message =>
      'Contract mismatch in $typeName.$field: expected $expected, got $actual';

  @override
  Object? get source => null;

  @override
  int? get offset => null;

  @override
  String toString() => 'ApiContractException: $message';
}

/// An amount as the API sends it: a finite JSON number, or a MySQL decimal string ("185.00").
num? readAmount(Object? value) => switch (value) {
  final num number when number.isFinite => number,
  final String text => switch (num.tryParse(text.trim())) {
    final num parsed when parsed.isFinite => parsed,
    _ => null,
  },
  _ => null,
};

String _describeActual(Map<String, Object?> json, String key) {
  if (!json.containsKey(key)) return 'missing';
  final value = json[key];
  if (value == null) return 'null';
  return value.runtimeType.toString();
}

/// Reads a required money value; throws [ApiContractException] when missing, null, or not a finite numeric value.
num requireAmount(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  if (!json.containsKey(key)) {
    throw ApiContractException(
      typeName: type,
      field: key,
      expected: 'amount',
      actual: 'missing',
    );
  }
  final parsed = readAmount(json[key]);
  if (parsed == null) {
    throw ApiContractException(
      typeName: type,
      field: key,
      expected: 'amount',
      actual: _describeActual(json, key),
    );
  }
  return parsed;
}

/// Reads an optional or nullable money value; returns null when absent or null, throws on invalid non-null values.
num? optionalAmount(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  final parsed = readAmount(value);
  if (parsed == null) {
    throw ApiContractException(
      typeName: type,
      field: key,
      expected: 'amount?',
      actual: value.runtimeType.toString(),
    );
  }
  return parsed;
}

int requireInt(Map<String, Object?> json, String key, {required String type}) {
  final value = json[key];
  if (value is num && value.isFinite) return value.toInt();
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'int',
    actual: _describeActual(json, key),
  );
}

int? optionalInt(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  if (value is num && value.isFinite) return value.toInt();
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'int?',
    actual: value.runtimeType.toString(),
  );
}

num requireNum(Map<String, Object?> json, String key, {required String type}) {
  final value = json[key];
  if (value is num && value.isFinite) return value;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'num',
    actual: _describeActual(json, key),
  );
}

num? optionalNum(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  if (value is num && value.isFinite) return value;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'num?',
    actual: value.runtimeType.toString(),
  );
}

String requireString(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value is String) return value;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'String',
    actual: _describeActual(json, key),
  );
}

String? optionalString(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  if (value is String) return value;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'String?',
    actual: value.runtimeType.toString(),
  );
}

bool requireBool(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value is bool) return value;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'bool',
    actual: _describeActual(json, key),
  );
}

bool? optionalBool(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  if (value is bool) return value;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'bool?',
    actual: value.runtimeType.toString(),
  );
}

Map<String, Object?> requireObject(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value is Map<String, Object?>) return value;
  if (value is Map) return Map<String, Object?>.from(value);
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'Map<String, Object?>',
    actual: _describeActual(json, key),
  );
}

Map<String, Object?>? optionalObject(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  if (value is Map<String, Object?>) return value;
  if (value is Map) return Map<String, Object?>.from(value);
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'Map<String, Object?>?',
    actual: value.runtimeType.toString(),
  );
}

List<Object?> requireList(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value is List<Object?>) return value;
  if (value is List) return List<Object?>.from(value);
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'List',
    actual: _describeActual(json, key),
  );
}

List<Object?>? optionalList(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  if (value is List<Object?>) return value;
  if (value is List) return List<Object?>.from(value);
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'List?',
    actual: value.runtimeType.toString(),
  );
}

T requireDto<T>(
  Object? item,
  T Function(Map<String, Object?>) parser, {
  required String type,
  required String field,
}) {
  if (item is Map<String, Object?>) return parser(item);
  if (item is Map) return parser(Map<String, Object?>.from(item));
  throw ApiContractException(
    typeName: type,
    field: field,
    expected: 'Map<String, Object?>',
    actual: item == null ? 'null' : item.runtimeType.toString(),
  );
}
