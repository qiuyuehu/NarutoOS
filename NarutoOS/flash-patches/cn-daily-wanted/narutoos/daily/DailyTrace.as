package narutoos.daily
{
    import flash.external.ExternalInterface;

    public final class DailyTrace
    {
        private static const PREFIX:String = "[ASSIST-TRACE] ";
        private static const REVISION:String = "daily-role-quiz-20261201";
        private static const TOKEN:RegExp = /^[A-Za-z][A-Za-z0-9_.-]{0,23}$/;
        private static var loadedRegions:Object = {};
        private static var roundCounter:uint = 0;

        private var context:String;

        public function DailyTrace(region:String, task:String, round:uint)
        {
            context = "daily region=" + token(region) + " round=" + round + " task=" + token(task);
        }

        public static function loaded(region:String):void
        {
            if ((region != "cn" && region != "br") || loadedRegions[region]) return;
            if (emit("daily region=" + region + " round=0 task=hud event=loaded rev=" + REVISION))
                loadedRegions[region] = true;
        }

        public static function nextRound():uint { return ++roundCounter; }

        // Call only for changed state or significant native events, not each poll.
        // All text fields are short enums; player data and error messages stay out.
        public function event(trigger:String, from:String = "", to:String = "", reason:String = "", flags:uint = 0):void
        {
            emit(context + " event=" + token(trigger) + " from=" + token(from) + " to=" + token(to) +
                " reason=" + token(reason) + " flags=" + flags.toString(16));
        }

        private static function token(value:String):String
        {
            return value != null && TOKEN.test(value) ? value : "-";
        }

        private static function emit(details:String):Boolean
        {
            var message:String = PREFIX + details;
            if (message.length > 240) return false;
            try
            {
                if (!ExternalInterface.available) return false;
                ExternalInterface.call("console.log", message);
            }
            catch (error:Error)
            {
                return false;
            }
            return true;
        }
    }
}
