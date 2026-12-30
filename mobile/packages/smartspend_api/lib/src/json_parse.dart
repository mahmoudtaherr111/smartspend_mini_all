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

/// Reads an exact integer value, accepting `int` and integral finite `double` (e.g. `10.0`) while rejecting
/// fractional doubles like `10.5` or non-finite numbers.
int? readExactInt(Object? value) {
  if (value is int) return value;
  if (value is double &&
      value.isFinite &&
      value == value.truncateToDouble() &&
      value >= -9007199254740992 &&
      value <= 9007199254740992) {
    return value.toInt();
  }
  return null;
}

String _describeActual(Map<String, Object?> json, String key) {
  if (!json.containsKey(key)) return 'missing';
  final value = json[key];
  if (value == null) return 'null';
  return value.runtimeType.toString();
}

void _requireKey(
  Map<String, Object?> json,
  String key, {
  required String type,
  required String expected,
}) {
  if (!json.containsKey(key)) {
    throw ApiContractException(
      typeName: type,
      field: key,
      expected: expected,
      actual: 'missing',
    );
  }
}

/// Reads a required money value; throws [ApiContractException] when missing, null, or not a finite numeric value.
num requireAmount(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'amount');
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

/// Reads a required-but-nullable money value; throws [ApiContractException] when the key is absent or invalid,
/// and returns null only when the key is explicitly present with a null value.
num? requireNullableAmount(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'amount?');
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

/// Reads an optional money value; returns null when absent or null, throws on invalid non-null values.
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
  final parsed = readExactInt(json[key]);
  if (parsed != null) return parsed;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'int',
    actual: _describeActual(json, key),
  );
}

int? requireNullableInt(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'int?');
  final value = json[key];
  if (value == null) return null;
  final parsed = readExactInt(value);
  if (parsed != null) return parsed;
  throw ApiContractException(
    typeName: type,
    field: key,
    expected: 'int?',
    actual: value.runtimeType.toString(),
  );
}

int? optionalInt(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  final value = json[key];
  if (value == null) return null;
  final parsed = readExactInt(value);
  if (parsed != null) return parsed;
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

num? requireNullableNum(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'num?');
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

String? requireNullableString(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'String?');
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

bool? requireNullableBool(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'bool?');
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

Map<String, Object?>? requireNullableObject(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'Map<String, Object?>?');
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

List<Object?>? requireNullableList(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'List?');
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

/// Reads a required dynamic/unknown field whose key must be present (explicit `null` is allowed when nullable).
Object? requireDynamic(
  Map<String, Object?> json,
  String key, {
  required String type,
}) {
  _requireKey(json, key, type: type, expected: 'Object?');
  return json[key];
}

/// Validates that a top-level procedure response is a JSON object map before passing it to a DTO decoder.
Map<String, Object?> requirePayloadObject(
  Object? value, {
  required String type,
}) {
  if (value is Map<String, Object?>) return value;
  if (value is Map) return Map<String, Object?>.from(value);
  throw ApiContractException(
    typeName: type,
    field: '<root>',
    expected: 'Map<String, Object?>',
    actual: value == null ? 'null' : value.runtimeType.toString(),
  );
}

/// Validates that a top-level procedure response is a JSON array before decoding its DTO items.
List<Object?> requirePayloadList(Object? value, {required String type}) {
  if (value is List<Object?>) return value;
  if (value is List) return List<Object?>.from(value);
  throw ApiContractException(
    typeName: type,
    field: '<root>',
    expected: 'List',
    actual: value == null ? 'null' : value.runtimeType.toString(),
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

T? requireNullableDto<T>(
  Object? item,
  T Function(Map<String, Object?>) parser, {
  required String type,
  required String field,
}) {
  if (item == null) return null;
  return requireDto(item, parser, type: type, field: field);
}
