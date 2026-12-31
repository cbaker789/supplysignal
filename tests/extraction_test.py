import importlib.util
import pathlib
import unittest

path = pathlib.Path(__file__).resolve().parents[1] / "services/extraction/server.py"
spec = importlib.util.spec_from_file_location("extraction", path)
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class ExtractionTests(unittest.TestCase):
    def test_markdown_wrapped_json_and_missing_dates(self):
        result = gateway.parse_model_result('```json\n{"lines":[{"quantity":2,"unit_price":8,"delivery_date":"next Friday"}],"warnings":[]}\n```')
        self.assertIsNone(result["lines"][0]["delivery_date"])
        self.assertEqual(result["lines"][0]["quantity"], 2)

    def test_negative_and_boolean_values_require_review(self):
        result = gateway.parse_model_result('{"lines":[{"quantity":true,"unit_price":-2}]}')
        self.assertIsNone(result["lines"][0]["quantity"])
        self.assertIsNone(result["lines"][0]["unit_price"])

    def test_bad_model_shape_fails_closed(self):
        with self.assertRaises(ValueError):
            gateway.parse_model_result('{"lines":"guessed facts"}')
        with self.assertRaises(ValueError):
            gateway.parse_model_result('Here is my answer!')

    def test_nonfinite_numbers_and_impossible_dates_are_not_accepted(self):
        result = gateway.parse_model_result('{"lines":[{"quantity":NaN,"delivery_date":"2027-02-30"}]}')
        self.assertIsNone(result["lines"][0]["quantity"])
        self.assertIsNone(result["lines"][0]["delivery_date"])

    def test_image_content_preserves_the_original_mime(self):
        parts = gateway.document_parts(b"test image bytes", "image/png")
        self.assertTrue(parts[0]["image_url"]["url"].startswith("data:image/png;base64,"))

    def test_text_is_passed_as_untrusted_content_without_truncation(self):
        parts = gateway.document_parts(b"Supplier text", "text/plain")
        self.assertIn("Supplier text", parts[0]["text"])
        with self.assertRaises(ValueError):
            gateway.document_parts(b"x" * 40001, "text/plain")


if __name__ == "__main__":
    unittest.main()
