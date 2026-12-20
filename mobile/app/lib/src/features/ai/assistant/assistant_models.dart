/// The app's two assistants, Loji and Hazem (decision 0085), as `assistant.get` describes them: the ones the admin
/// has on, the person's own choice (null until they choose, when the app asks once) and who answers now.
enum AssistantGender {
  female,
  male;

  static AssistantGender parse(Object? value) =>
      value == 'male' ? AssistantGender.male : AssistantGender.female;
}

final class AssistantPersona {
  const AssistantPersona({
    required this.id,
    required this.nameAr,
    required this.nameEn,
    required this.gender,
    required this.taglineAr,
    required this.taglineEn,
  });

  static AssistantPersona? tryParse(Map<String, Object?> json) {
    final id = json['id'];
    final nameAr = json['nameAr'];
    if (id is! String || nameAr is! String) return null;
    return AssistantPersona(
      id: id,
      nameAr: nameAr,
      nameEn: (json['nameEn'] as String?) ?? nameAr,
      gender: AssistantGender.parse(json['gender']),
      taglineAr: (json['taglineAr'] as String?) ?? '',
      taglineEn: (json['taglineEn'] as String?) ?? '',
    );
  }

  final String id;
  final String nameAr;
  final String nameEn;
  final AssistantGender gender;
  final String taglineAr;
  final String taglineEn;

  bool get isFemale => gender == AssistantGender.female;

  /// The name in the interface language; the assistant's own words stay Arabic (decision 0020).
  String name({required bool arabic}) => arabic ? nameAr : nameEn;
  String tagline({required bool arabic}) => arabic ? taglineAr : taglineEn;
}

final class AssistantChoice {
  const AssistantChoice({
    required this.personas,
    required this.chosen,
    required this.current,
  });

  factory AssistantChoice.fromJson(Map<String, Object?> json) {
    final list = json['personas'];
    return AssistantChoice(
      personas: [
        if (list is List<Object?>)
          for (final item in list)
            if (item is Map<String, Object?>) ?AssistantPersona.tryParse(item),
      ],
      chosen: json['chosen'] as String?,
      current: (json['current'] as String?) ?? 'loji',
    );
  }

  final List<AssistantPersona> personas;

  /// The person's own choice; null means the app should ask before the first chat or call.
  final String? chosen;

  /// Who answers now: the choice, else the first the admin has on.
  final String current;

  AssistantPersona? byId(String? id) {
    for (final persona in personas) {
      if (persona.id == id) return persona;
    }
    return null;
  }

  AssistantPersona? get currentPersona =>
      byId(current) ?? (personas.isEmpty ? null : personas.first);

  /// Asked once, when there is a real choice to make.
  bool get needsChoice => chosen == null && personas.length > 1;

  AssistantChoice withChosen(String id) =>
      AssistantChoice(personas: personas, chosen: id, current: id);
}
