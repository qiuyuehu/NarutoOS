package narutoos.daily
{
    import flash.display.Stage;
    import flash.utils.getQualifiedClassName;

    internal final class QuizBox
    {
        private static const NAME:String = "QuizPanel";
        private static const NATIVE_CLASS:String = "com.tencent.morefun.naruto.plugin.quiz.view::QuizPanel";

        public static function matches(box:Object, brazil:Boolean):Boolean
        {
            if (box == null) return false;
            // BR omits the BaseBox name argument, so its panel is named baseBox<N>.
            return (!brazil && box.name == NAME) || getQualifiedClassName(box) == NATIVE_CLASS;
        }

        public static function find(manager:Object, stage:Stage, brazil:Boolean):Object
        {
            if (!brazil)
            {
                var named:Object = manager.getBoxByName(NAME);
                return isOpening(named, stage) ? named : null;
            }

            for each (var candidate:Object in manager.showingList)
            {
                if (matches(candidate, brazil) && isOpening(candidate, stage)) return candidate;
            }
            return null;
        }

        public static function isOpening(box:Object, stage:Stage):Boolean
        {
            return box != null && box.isShow && stage != null && box.stage === stage;
        }

        public static function readQuestionNumber(view:Object):int
        {
            var match:Object = /^\s*(\d+)\s*[.．]/.exec(readPrompt(view));
            return match != null ? int(match[1]) : -1;
        }

        public static function questionKey(view:Object, number:int):String
        {
            var prompt:String = readPrompt(view).replace(/\s+/g, " ");
            return prompt.length > 0 ? String(number) + "|" + prompt : "";
        }

        private static function readPrompt(view:Object):String
        {
            var question:Object = view != null ? view.questionArea : null;
            if (question == null || question.questionText == null) return "";
            return String(question.questionText.htmlText).replace(/<[^>]*>/g, "");
        }
    }
}
