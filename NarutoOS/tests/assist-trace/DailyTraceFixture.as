package
{
    import flash.display.Sprite;
    import flash.external.ExternalInterface;
    import narutoos.daily.DailyTrace;

    public final class DailyTraceFixture extends Sprite
    {
        public function DailyTraceFixture()
        {
            ExternalInterface.addCallback("replay", replay);
        }

        private function replay(region:String):Boolean
        {
            DailyTrace.loaded(region);
            DailyTrace.loaded(region);
            new DailyTrace(region, "strong", DailyTrace.nextRound()).event(
                "showResult", "fighting", "returning", "awardPending", 31);
            new DailyTrace(region, "quiz", DailyTrace.nextRound()).event(
                "navigate", "entering", "waiting", "https://private.example/?token=demo\n");
            return true;
        }
    }
}
